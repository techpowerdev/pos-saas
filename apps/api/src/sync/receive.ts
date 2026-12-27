import type { PushedOperation, PushResponse } from '@pos/core';
import type { Database, ShopTransaction } from '../platform/index.ts';
import { appendAudit } from './audit-append.ts';
import { moveCash } from './cash-move.ts';
import { hashContent, toStoredPayload } from './content.ts';
import { isTransient, toRejected } from './database-error.ts';
import { type OperationHandler, type ReceivedOperation, Rejected, type Sender } from './handler.ts';
import { createOrder } from './order-create.ts';
import { createRefund } from './refund-create.ts';
import { receivedBytes } from './send-limit.ts';
import { closeShift } from './shift-close.ts';
import { openShift } from './shift-open.ts';
import { moveStock } from './stock-move.ts';
import { cancelTicketItems } from './ticket-cancel.ts';
import { moveTicketToTable } from './ticket-move.ts';
import { orderToTicket } from './ticket-order.ts';

/** ตัวรับตามชนิดงาน งานชนิดใหม่เพิ่มที่นี่ที่เดียว */
const HANDLERS: ReadonlyMap<string, OperationHandler> = new Map([
  ['shift.open', openShift],
  ['shift.close', closeShift],
  ['cash.move', moveCash],
  ['order.create', createOrder],
  ['refund.create', createRefund],
  ['audit.append', appendAudit],
  ['stock.move', moveStock],
  ['ticket.order', orderToTicket],
  ['ticket.cancel', cancelTicketItems],
  ['ticket.move', moveTicketToTable],
]);

export type OperationResult = PushResponse['results'][number];
/** งานที่โค้ดผิดพลาด ใช้เขียน log */
export type OnInternalError = (error: unknown, operation: ReceivedOperation) => void;

/**
 * รับหนึ่งงานใน transaction เดียว (ADR A4-01) งานที่ตรวจไม่ผ่านถูกกักพร้อมเนื้อหาเต็ม
 * throw เฉพาะเมื่อยังไม่ได้บันทึกอะไร เครื่องจึงส่งใหม่ได้
 */
export async function receiveOperation(
  database: Database,
  sender: Sender,
  pushed: PushedOperation,
  onInternalError: OnInternalError,
): Promise<OperationResult> {
  const { opId, ...content } = pushed;
  const operation: ReceivedOperation = {
    ...pushed,
    payloadHash: hashContent(content),
    waived: [],
    reviewedBy: null,
  };
  return database.withShop(sender.shopId, async (tx) => {
    const reserved = await reserve(tx, sender, operation);
    if (!reserved) return repeated(tx, sender, operation);
    const rejected = reserved.revoked
      ? new Rejected('device_revoked')
      : await applyOperation(tx, sender, operation, onInternalError);
    if (!rejected) return { opId, status: 'applied', errorCode: null };
    await quarantine(tx, sender.shopId, operation, rejected);
    return { opId, status: 'quarantined', errorCode: rejected.code };
  });
}

/** จองรหัสงานก่อนบันทึก งานรหัสเดิมที่มาพร้อมกันจะรอตรงนี้ คืน null ถ้ารหัสหรือลำดับถูกใช้แล้ว */
async function reserve(
  tx: ShopTransaction,
  { shopId, deviceId }: Sender,
  { opId, seq, type, payload, payloadHash }: ReceivedOperation,
): Promise<{ revoked: boolean } | null> {
  const { rows } = await tx.query<{ revoked: boolean }>(
    `INSERT INTO pos.sync_ops
       (shop_id, op_id, device_id, device_seq, op_type, payload_hash, status, received_bytes)
     VALUES ($1, $2, $3, $4, $5, $6, 'applied', $7)
     ON CONFLICT DO NOTHING
     RETURNING (SELECT d.revoked_at IS NOT NULL FROM pos.devices d
                WHERE d.shop_id = $1 AND d.id = $3) AS revoked`,
    [shopId, opId, deviceId, seq, type, payloadHash, receivedBytes(toStoredPayload(payload))],
  );
  return rows[0] ?? null;
}

/** คืนสาเหตุถ้าไม่รับ โดยย้อนสิ่งที่ตัวรับบันทึกไปแล้วทั้งหมด */
export async function applyOperation(
  tx: ShopTransaction,
  sender: Sender,
  operation: ReceivedOperation,
  onInternalError: OnInternalError,
): Promise<Rejected | null> {
  await tx.query('SAVEPOINT before_apply');
  try {
    const handler = HANDLERS.get(operation.type);
    if (!handler) throw new Rejected('unknown_type');
    await handler(tx, sender, operation);
    // กฎที่ฐานข้อมูลตรวจตอนจบ transaction ต้องรู้ผลตอนนี้ จึงจะกักใน transaction เดียวกันได้
    await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
    return null;
  } catch (error) {
    if (isTransient(error)) throw error;
    // ถ้าการเชื่อมต่อขาด คำสั่งนี้ไม่สำเร็จ และเครื่องจะส่งงานนี้ใหม่
    await tx.query('ROLLBACK TO SAVEPOINT before_apply');
    const rejected = toRejected(error);
    if (rejected) return rejected;
    onInternalError(error, operation);
    return new Rejected('internal_error');
  }
}

async function quarantine(
  tx: ShopTransaction,
  shopId: string,
  { opId, entityId, occurredAt, payload }: ReceivedOperation,
  { code, detail }: Rejected,
): Promise<void> {
  await tx.query(
    `UPDATE pos.sync_ops SET status = 'quarantined' WHERE shop_id = $1 AND op_id = $2`,
    [shopId, opId],
  );
  await tx.query(
    `INSERT INTO pos.sync_quarantine
       (shop_id, op_id, payload, error_code, error_detail, entity_id, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [shopId, opId, toStoredPayload(payload), code, detail, entityId, toStoredTime(occurredAt)],
  );
}

/** PostgreSQL รับเขตเวลาได้แคบกว่า ISO 8601 */
const toStoredTime = (time: string) => new Date(time).toISOString();

/** รหัสงานหรือลำดับนี้เคยรับแล้ว ถ้าเป็นงานเดิมตอบผลเดิม ถ้าเนื้อหาต่างเก็บไว้ให้ตรวจ */
async function repeated(
  tx: ShopTransaction,
  { shopId, deviceId }: Sender,
  operation: ReceivedOperation,
): Promise<OperationResult> {
  const { opId, seq, type, entityId, occurredAt, payload, payloadHash } = operation;
  const { rows } = await tx.query<{ error_code: OperationResult['errorCode'] }>(
    `SELECT CASE WHEN o.status = 'quarantined' THEN q.error_code END AS error_code
     FROM pos.sync_ops o LEFT JOIN pos.sync_quarantine q USING (shop_id, op_id)
     WHERE o.shop_id = $1 AND o.op_id = $2 AND o.device_id = $3 AND o.payload_hash = $4`,
    [shopId, opId, deviceId, payloadHash],
  );
  const earlier = rows[0];
  if (earlier) {
    const { error_code: errorCode } = earlier;
    return { opId, status: errorCode ? 'quarantined' : 'duplicate', errorCode };
  }
  const stored = toStoredPayload(payload);
  await tx.query(
    `INSERT INTO pos.sync_conflicts
       (shop_id, id, device_id, op_id, device_seq, op_type, entity_id, occurred_at,
        payload_hash, payload, received_bytes)
     VALUES ($1, uuidv7(), $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT DO NOTHING`,
    [
      shopId,
      deviceId,
      opId,
      seq,
      type,
      entityId,
      toStoredTime(occurredAt),
      payloadHash,
      stored,
      receivedBytes(stored),
    ],
  );
  return { opId, status: 'quarantined', errorCode: 'operation_conflict' };
}
