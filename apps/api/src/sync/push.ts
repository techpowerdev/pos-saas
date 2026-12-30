import {
  type MissingRange,
  type PushRequest,
  type PushResponse,
  pushResponseSchema,
} from '@pos/core';
import { type Database, isShopBusy } from '../platform/index.ts';
import type { Sender } from './handler.ts';
import { findLostOperations } from './lost-operations.ts';
import { findQueueOwner } from './previous-device.ts';
import { countQuarantined } from './quarantine-list.ts';
import { releaseAfterPush } from './quarantine-resolve.ts';
import { type OnInternalError, type OperationResult, receiveOperation } from './receive.ts';
import { requireRoom } from './send-limit.ts';

type Reporter = {
  onInternalError: OnInternalError;
  /** หยุดกลางชุด งานที่เหลือเครื่องต้องส่งใหม่ */
  onInterrupted: (error: unknown) => void;
  /** เครื่องนี้ส่งข้อมูลเต็มเพดาน */
  onLimited: (deviceId: string) => void;
  /** เซิร์ฟเวอร์ไม่มีงานที่เคยตอบรับแล้ว เกิดโดยไม่มีการกู้ฐานข้อมูลคือข้อมูลหาย */
  onLost: (deviceId: string, missing: MissingRange[]) => void;
  /** บันทึกงานแล้ว แต่ตรวจงานที่รออยู่ตามให้ไม่ได้ เจ้าของยังกดตรวจเองได้ */
  onReleaseFailed: (error: unknown) => void;
};

/** รับทีละงานตามลำดับ ถ้าฐานข้อมูลขัดข้องกลางชุด ตอบเฉพาะงานที่บันทึกแล้ว */
export async function push(
  database: Database,
  signedIn: Sender,
  { deviceId, operations, pendingCount, lastSavedOpId }: PushRequest,
  { onInternalError, onInterrupted, onLimited, onLost, onReleaseFailed }: Reporter,
): Promise<PushResponse> {
  const sender = await findQueueOwner(database, signedIn, deviceId);
  await requireRoom(database, sender, () => onLimited(sender.deviceId));
  const missing = lastSavedOpId && (await findLostOperations(database, sender, lastSavedOpId));
  if (missing) {
    onLost(sender.deviceId, missing);
    const finished = await finish(database, sender, pendingCount);
    return pushResponseSchema.parse({ results: [], missing, ...finished });
  }
  const results: OperationResult[] = [];
  const appliedIds: string[] = [];
  const waitingOpIds: string[] = [];
  for (const operation of operations) {
    try {
      const result = await receiveOperation(database, sender, operation, onInternalError);
      results.push(result);
      if (result.status === 'applied') appliedIds.push(operation.entityId);
      if (result.errorCode === 'missing_reference') waitingOpIds.push(operation.opId);
    } catch (error) {
      if (results.length === 0) throw error;
      onInterrupted(error);
      break;
    }
  }
  try {
    const context = { database, shopId: sender.shopId, onInternalError };
    await releaseAfterPush(context, appliedIds, waitingOpIds);
  } catch (error) {
    if (!isShopBusy(error)) onReleaseFailed(error);
  }
  const finished = await finish(database, sender, pendingCount - results.length);
  return pushResponseSchema.parse({ results, ...finished });
}

async function finish(
  database: Database,
  sender: Sender,
  pending: number,
): Promise<Omit<PushResponse, 'results'>> {
  const { shopId, deviceId } = sender;
  return database.withShop(shopId, async (tx) => {
    const { rows } = await tx.query<{ now: Date; last_rev: string }>(
      `UPDATE pos.devices SET pending_ops = $3,
         -- เครื่องที่ถูกถอดไม่มีใครบันทึกเวลาให้ หน้าเครื่องขายใช้ดูว่าจำนวนนี้แจ้งหลังถูกถอด
         last_seen_at = CASE WHEN revoked_at IS NULL THEN last_seen_at ELSE now() END
       WHERE shop_id = $1 AND id = $2
       RETURNING now(), (SELECT last_rev FROM pos.shop_revs WHERE shop_id = $1) AS last_rev`,
      [shopId, deviceId, Math.max(0, pending)],
    );
    const row = rows[0];
    if (!row) throw new Error('ไม่พบเครื่องที่ส่งงาน');
    return {
      serverTime: row.now.toISOString(),
      lastRev: Number(row.last_rev),
      quarantined: await countQuarantined(tx, sender),
    };
  });
}
