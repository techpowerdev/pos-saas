import {
  type AcceptRevoked,
  type AcceptRevokedResult,
  fromJsonNames,
  type QuarantinedItem,
  type QuarantineResult,
  type resolveQuarantineSchema,
  waivedCodes,
} from '@pos/core';
import type { z } from 'zod';
import { audit } from '../account/index.ts';
import { AppError, type Database, isShopBusy, type ShopTransaction } from '../platform/index.ts';
import { type ReceivedOperation, Rejected, type Sender } from './handler.ts';
import { readItem } from './quarantine-list.ts';
import { applyOperation, type OnInternalError } from './receive.ts';

type Owner = { shopId: string; staffId: string };
/** `staffId` เป็น `null` เมื่อระบบตรวจตามเองโดยไม่มีใครกด */
type Reviewer = { shopId: string; staffId: string | null };
type Decision = z.output<typeof resolveQuarantineSchema>;
type ReviewContext = { database: Database; owner: Reviewer; onInternalError: OnInternalError };
type Context = ReviewContext & { owner: Owner };

/** เวลาที่ใช้กับงานหลายรายการในหนึ่งคำขอ ที่เหลือทำต่อในคำขอถัดไป */
const TIME_LIMIT_MS = 8_000;
/** เวลาที่ใช้กับงานที่รอแต่ไม่ได้อ้างถึงสิ่งที่เพิ่งผ่าน เจ้าของจึงไม่ต้องรองานที่อาจไม่มีวันผ่าน */
const OTHERS_TIME_LIMIT_MS = 1_000;

const alreadyResolved = () => new AppError(409, 'quarantine_resolved', 'รายการนี้มีคนจัดการไปแล้ว');

/** เจ้าของตัดสินหนึ่งงาน ถ้าผ่าน งานที่รองานนี้อยู่จะถูกตรวจตาม */
export async function resolveQuarantined(
  context: Context,
  id: string,
  decision: Decision,
): Promise<QuarantineResult> {
  const { appliedId, ...result } = await settle(context, id, decision);
  const released =
    appliedId === null ? 0 : await releaseWaiting(context, [appliedId], Date.now() + TIME_LIMIT_MS);
  return { ...result, released };
}

/** รับงานค้างทั้งหมดของเครื่องที่ถูกถอด เท่าที่เจ้าของเห็นตอนกด */
export async function acceptRevoked(
  context: Context,
  { deviceId, lastId }: AcceptRevoked,
): Promise<AcceptRevokedResult> {
  const { database, owner } = context;
  const deadline = Date.now() + TIME_LIMIT_MS;
  const { rows } = await database.withShop(owner.shopId, (tx) =>
    tx.query<{ op_id: string }>(
      `SELECT o.op_id FROM pos.sync_quarantine q JOIN pos.sync_ops o USING (shop_id, op_id)
       WHERE q.shop_id = $1 AND q.resolved_at IS NULL AND q.error_code = 'device_revoked'
         AND o.device_id = $2 AND (o.received_at, o.op_id) <=
           (SELECT received_at, op_id FROM pos.sync_ops WHERE shop_id = $1 AND op_id = $3)
       ORDER BY o.received_at, o.op_id`,
      [owner.shopId, deviceId, lastId],
    ),
  );
  let done = 0;
  const accepted: string[] = [];
  let failed = 0;
  let isBusy = false;
  for (const { op_id: id } of rows) {
    if (Date.now() > deadline) break;
    try {
      const result = await settleIfOpen(context, id, {
        action: 'accept',
        errorCode: 'device_revoked',
      });
      done += 1;
      if (result?.appliedId) accepted.push(result.appliedId);
      if (result?.status === 'quarantined') failed += 1;
    } catch (error) {
      // หน้าจอทำต่อเองเฉพาะเมื่อคำขอนี้มีความคืบหน้า ถ้าไม่มีต้องบอกให้ลองใหม่
      if (!isShopBusy(error) || accepted.length + failed === 0) throw error;
      isBusy = true;
      break;
    }
  }
  // ร้านยังเต็มอยู่ จึงไม่รอซ้ำ คำขอถัดไปตรวจงานที่รอให้เอง
  const released =
    accepted.length > 0 && !isBusy ? await releaseWaiting(context, accepted, deadline) : 0;
  return { accepted: accepted.length, failed, remaining: rows.length - done, released };
}

/**
 * ตรวจงานที่อ้างถึงสิ่งที่ยังไม่มีอีกครั้ง คืนจำนวนที่ผ่าน
 * เริ่มจากงานที่อ้างถึงสิ่งที่เพิ่งผ่าน เช่น บิลในกะที่เพิ่งรับ แล้วจึงงานอื่นที่ไม่ได้ตรวจนานที่สุด
 * ถ้าร้านเต็มส่วนแบ่งจะหยุดแค่นั้น เพราะสิ่งที่เจ้าของกดบันทึกแล้ว ที่เหลือยังอยู่ในรายการให้กดตรวจ
 */
async function releaseWaiting(
  context: Context,
  appliedIds: readonly string[],
  deadline: number,
): Promise<number> {
  const progress = { released: 0 };
  try {
    await recheckWaiting(context, appliedIds, deadline, progress);
  } catch (error) {
    if (!isShopBusy(error)) throw error;
  }
  return progress.released;
}

/**
 * ตรวจงานที่รอสิ่งที่เพิ่งรับจากเครื่อง โดยเจ้าของไม่ต้องกด เช่น ใบคืนที่มาถึงก่อนบิลของอีกเครื่อง (spec A11)
 * งานที่ผ่านแล้วอาจมีงานอื่นรออยู่อีก จึงตรวจต่อเป็นทอด ๆ
 * `waitingOpIds` คืองานที่เพิ่งกัก ต้องตรวจซ้ำหลังบันทึก เพราะสิ่งที่รออาจถูกบันทึกพร้อมกันพอดีจนต่างฝ่ายต่างไม่เห็นกัน
 * งานที่เจ้าของเคยรับเรื่องไว้ต้องมีชื่อคนรับ จึงรอให้เจ้าของกดเหมือนเดิม
 */
export async function releaseAfterPush(
  context: Omit<ReviewContext, 'owner'> & { shopId: string },
  appliedIds: readonly string[],
  waitingOpIds: readonly string[],
): Promise<void> {
  const { shopId, ...rest } = context;
  const review: ReviewContext = { ...rest, owner: { shopId, staffId: null } };
  const deadline = Date.now() + TIME_LIMIT_MS;
  const recheckAll = async (opIds: readonly string[]) => {
    const released: string[] = [];
    for (const id of opIds) {
      if (Date.now() > deadline) break;
      const result = await settleIfOpen(review, id, { action: 'retry', isAutomatic: true });
      if (result?.appliedId) released.push(result.appliedId);
    }
    return released;
  };
  let ids = [...appliedIds, ...(await recheckAll(waitingOpIds))];
  while (ids.length > 0 && Date.now() <= deadline) {
    const waiting = (await findWaiting(review, ids)).filter(
      (item) => item.is_related && item.accepted_code === null,
    );
    ids = await recheckAll(waiting.map((item) => item.op_id));
  }
}

/** งานที่อ้างถึงสิ่งที่ยังไม่มี งานที่อ้างถึง `appliedIds` อยู่ก่อน */
async function findWaiting(
  { database, owner }: ReviewContext,
  appliedIds: readonly string[],
): Promise<{ op_id: string; is_related: boolean; accepted_code: string | null }[]> {
  const { rows } = await database.withShop(owner.shopId, (tx) =>
    tx.query<{ op_id: string; is_related: boolean; accepted_code: string | null }>(
      `SELECT o.op_id, q.accepted_code, EXISTS (
         SELECT 1 FROM regexp_matches(lower(q.payload::text),
           '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', 'g') AS found (id)
         WHERE found.id[1]::uuid = ANY ($2::uuid[]))
         OR q.entity_id = ANY ($2::uuid[]) AS is_related
       FROM pos.sync_quarantine q JOIN pos.sync_ops o USING (shop_id, op_id)
       WHERE q.shop_id = $1 AND q.resolved_at IS NULL AND q.error_code = 'missing_reference'
       ORDER BY is_related DESC, q.checked_at NULLS FIRST, o.received_at, o.op_id`,
      [owner.shopId, appliedIds],
    ),
  );
  return rows;
}

async function recheckWaiting(
  context: Context,
  appliedIds: readonly string[],
  deadline: number,
  progress: { released: number },
): Promise<void> {
  const rows = await findWaiting(context, appliedIds);
  let othersDeadline: number | undefined;
  for (const { op_id: id, is_related: isRelated } of rows) {
    if (!isRelated) othersDeadline ??= Math.min(deadline, Date.now() + OTHERS_TIME_LIMIT_MS);
    if (Date.now() > (othersDeadline ?? deadline)) break;
    const result = await settleIfOpen(context, id, { action: 'retry', isAutomatic: true });
    if (result?.status === 'applied') progress.released += 1;
  }
}

/** `null` คือมีคนจัดการหรือสาเหตุเปลี่ยนไประหว่างนี้ */
async function settleIfOpen(...args: Parameters<typeof settle>) {
  try {
    return await settle(...args);
  } catch (error) {
    if (error instanceof AppError && error.statusCode < 500) return null;
    throw error;
  }
}

type Settled = Omit<QuarantineResult, 'released'> & {
  /** รหัสของสิ่งที่เพิ่งบันทึก เช่น กะ */
  appliedId: string | null;
};
type Kept = {
  id: string;
  errorCode: string;
  /** เรื่องที่เจ้าของรับไปก่อนหน้านี้ */
  acceptedCode: string | null;
  receivedAfterRevoked: boolean;
  sender: Sender;
  operation: Omit<ReceivedOperation, 'waived' | 'reviewedBy'>;
};

function settle(
  { database, owner, onInternalError }: ReviewContext,
  requestedId: string,
  decision: Decision | { action: 'retry'; isAutomatic: true },
): Promise<Settled> {
  return database.withShop(owner.shopId, async (tx) => {
    const id = await lockOpen(tx, owner.shopId, requestedId);
    const item = await readItem(tx, owner.shopId, id);
    if (!item) throw new Error('ไม่พบงานที่เพิ่งล็อกไว้');
    const record = (result: string, extra: object = {}) =>
      audit(tx, {
        shopId: owner.shopId,
        staffId: owner.staffId,
        action: `quarantine.${decision.action}`,
        entity: 'sync_operation',
        entityId: id,
        before: { error_code: item.errorCode },
        after: {
          type: item.type,
          receipt_no: item.receiptNo,
          total_satang: item.totalSatang,
          result,
          ...extra,
        },
      });

    if (decision.action === 'dismiss') {
      await close(tx, owner.shopId, id, 'dismissed');
      await record('dismissed', { reason: decision.reason, note: decision.note });
      return { status: 'dismissed', item: null, appliedId: null };
    }
    const kept = await readKept(tx, owner.shopId, id);
    // เรื่องที่เจ้าของรับไว้ต้องบันทึกชื่อคนรับ จึงรอให้เจ้าของกดตรวจ
    if (owner.staffId === null && kept.acceptedCode !== null) {
      return { status: 'quarantined', item: null, appliedId: null };
    }
    const isAccepted = decision.action === 'accept';
    const waived = isAccepted
      ? requireAcceptable(item, decision.errorCode)
      : waivedCodes(kept.acceptedCode ?? '');
    const rejected = await recheck(
      tx,
      kept,
      { waived, reviewedBy: owner.staffId },
      onInternalError,
    );
    if (rejected) {
      const { code, detail } = rejected;
      await tx.query(
        `UPDATE pos.sync_quarantine
         SET error_code = $3, error_detail = $4, accepted_code = $5, checked_at = clock_timestamp()
         WHERE shop_id = $1 AND op_id = $2`,
        [owner.shopId, id, code, detail, waived.at(-1) ?? null],
      );
      // งานที่ตรวจตามเองแล้วยังไม่ผ่าน เจ้าของไม่ได้กด จึงไม่มีอะไรให้บันทึก
      if (!('isAutomatic' in decision)) await record(code);
      return { status: 'quarantined', item: await readItem(tx, owner.shopId, id), appliedId: null };
    }
    await tx.query(`UPDATE pos.sync_ops SET status = 'applied' WHERE shop_id = $1 AND op_id = $2`, [
      owner.shopId,
      id,
    ]);
    await close(tx, owner.shopId, id, isAccepted ? 'accepted' : 'retried');
    await record('applied', 'isAutomatic' in decision ? { automatic: true } : {});
    return { status: 'applied', item: null, appliedId: kept.operation.entityId };
  });
}

function requireAcceptable(item: QuarantinedItem, seenCode: string) {
  if (item.errorCode !== seenCode) {
    throw new AppError(409, 'quarantine_changed', 'สาเหตุของรายการนี้เปลี่ยนไปแล้ว กรุณาดูอีกครั้งก่อนรับ');
  }
  const waived = waivedCodes(item.errorCode);
  if (waived.length === 0) {
    throw new AppError(409, 'not_acceptable', 'รายการนี้รับเองไม่ได้ ต้องแก้สาเหตุแล้วกดตรวจอีกครั้ง');
  }
  return waived;
}

/** ล็อกงานไว้จนจบ เจ้าของสองคนกดพร้อมกันจึงสำเร็จคนเดียว คืนรหัสใน `sync_quarantine` */
async function lockOpen(tx: ShopTransaction, shopId: string, id: string): Promise<string> {
  const { rows } = await tx.query<{ resolved: boolean }>(
    `SELECT resolved_at IS NOT NULL AS resolved FROM pos.sync_quarantine
     WHERE shop_id = $1 AND op_id = $2 FOR UPDATE`,
    [shopId, id],
  );
  const kept = rows[0];
  if (kept?.resolved) throw alreadyResolved();
  return kept ? id : adoptConflict(tx, shopId, id);
}

/**
 * ย้ายงานที่รหัสหรือลำดับชนกันเข้า `sync_quarantine` เพื่อตรวจได้เหมือนงานอื่น
 * ลำดับใหม่ติดลบ จึงไม่ชนกับลำดับที่เครื่องจะใช้
 */
async function adoptConflict(tx: ShopTransaction, shopId: string, id: string): Promise<string> {
  const { rows } = await tx.query<{ resolved: boolean; device_id: string }>(
    `SELECT resolved_at IS NOT NULL AS resolved, device_id FROM pos.sync_conflicts
     WHERE shop_id = $1 AND id = $2 FOR UPDATE`,
    [shopId, id],
  );
  const conflict = rows[0];
  if (!conflict) throw new AppError(404, 'quarantine_not_found', 'ไม่พบรายการนี้');
  if (conflict.resolved) throw alreadyResolved();
  // สองงานของเครื่องเดียวกันที่ถูกจัดการพร้อมกันต้องได้คนละลำดับ
  await tx.query('SELECT 1 FROM pos.devices WHERE shop_id = $1 AND id = $2 FOR NO KEY UPDATE', [
    shopId,
    conflict.device_id,
  ]);
  const { rows: added } = await tx.query<{ op_id: string }>(
    `INSERT INTO pos.sync_ops
       (shop_id, op_id, device_id, device_seq, op_type, payload_hash, status, received_at)
     SELECT c.shop_id,
       CASE WHEN EXISTS (SELECT 1 FROM pos.sync_ops o
                         WHERE o.shop_id = $1 AND o.op_id = c.op_id)
         THEN uuidv7() ELSE c.op_id END,
       c.device_id,
       (SELECT least(min(o.device_seq), 0) - 1 FROM pos.sync_ops o
        WHERE o.shop_id = $1 AND o.device_id = c.device_id),
       c.op_type, c.payload_hash, 'quarantined', c.received_at
     FROM pos.sync_conflicts c WHERE c.shop_id = $1 AND c.id = $2
     RETURNING op_id`,
    [shopId, id],
  );
  const opId = added[0]?.op_id;
  if (!opId) throw new Error('ย้ายงานที่ชนกันไม่สำเร็จ');
  await tx.query(
    `INSERT INTO pos.sync_quarantine
       (shop_id, op_id, payload, error_code, entity_id, occurred_at)
     SELECT shop_id, $3, payload, 'operation_conflict', entity_id, occurred_at
     FROM pos.sync_conflicts WHERE shop_id = $1 AND id = $2`,
    [shopId, id, opId],
  );
  await tx.query(
    `UPDATE pos.sync_conflicts SET resolved_at = now(), resolution = 'moved'
     WHERE shop_id = $1 AND id = $2`,
    [shopId, id],
  );
  return opId;
}

async function readKept(tx: ShopTransaction, shopId: string, id: string): Promise<Kept> {
  // ลายนิ้วมือรวมลำดับไว้ด้วย งานที่ย้ายมาจึงหาลำดับเดิมของเครื่องจากลายนิ้วมือได้
  const { rows } = await tx.query<{
    op_type: string;
    payload_hash: string;
    payload: unknown;
    error_code: string;
    accepted_code: string | null;
    entity_id: string | null;
    occurred_at: Date | null;
    received_at: Date;
    device_seq: string;
    device_id: string;
    register_id: string;
    after_revoked: boolean;
  }>(
    `SELECT o.op_type, o.payload_hash, q.payload, q.error_code, q.accepted_code, q.entity_id, q.occurred_at,
            o.received_at, o.device_id, d.register_id,
            coalesce(o.received_at > d.revoked_at, false) AS after_revoked,
            coalesce((SELECT c.device_seq FROM pos.sync_conflicts c
                      WHERE c.shop_id = $1 AND c.device_id = o.device_id
                        AND c.payload_hash = o.payload_hash LIMIT 1), o.device_seq) AS device_seq
     FROM pos.sync_quarantine q
     JOIN pos.sync_ops o USING (shop_id, op_id)
     JOIN pos.devices d ON d.shop_id = o.shop_id AND d.id = o.device_id
     WHERE q.shop_id = $1 AND q.op_id = $2`,
    [shopId, id],
  );
  const row = rows[0];
  // สองช่องนี้ว่างได้เฉพาะงานที่กักก่อน migration 0003 ซึ่งยังไม่มีร้านใช้
  if (!row?.entity_id || !row.occurred_at) throw new Error('ข้อมูลของงานที่ถูกกักไม่ครบ');
  return {
    id,
    errorCode: row.error_code,
    acceptedCode: row.accepted_code,
    receivedAfterRevoked: row.after_revoked,
    sender: { shopId, deviceId: row.device_id, registerId: row.register_id },
    operation: {
      opId: id,
      seq: Number(row.device_seq),
      type: row.op_type,
      entityId: row.entity_id,
      occurredAt: row.occurred_at.toISOString(),
      payload: fromJsonNames(row.payload),
      payloadHash: row.payload_hash,
    },
  };
}

/** งานจากเครื่องที่ถูกถอดต้องให้เจ้าของกดรับเองก่อน การตรวจอีกครั้งจึงไม่ทำให้ผ่าน */
async function recheck(
  tx: ShopTransaction,
  { errorCode, receivedAfterRevoked, sender, operation }: Kept,
  review: Pick<ReceivedOperation, 'waived' | 'reviewedBy'>,
  onInternalError: OnInternalError,
): Promise<Rejected | null> {
  const needsOwner =
    errorCode === 'device_revoked' || (errorCode === 'operation_conflict' && receivedAfterRevoked);
  if (needsOwner && !review.waived.includes('device_revoked'))
    return new Rejected('device_revoked');
  return applyOperation(tx, sender, { ...operation, ...review }, onInternalError);
}

async function close(
  tx: ShopTransaction,
  shopId: string,
  id: string,
  resolution: 'accepted' | 'retried' | 'dismissed',
): Promise<void> {
  await tx.query(
    `UPDATE pos.sync_quarantine SET resolved_at = now(), resolution = $3
     WHERE shop_id = $1 AND op_id = $2`,
    [shopId, id, resolution],
  );
}
