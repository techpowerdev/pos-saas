import { type AuditAppend, auditAppendSchema, toJsonNames } from '@pos/core';
import { audit } from '../account/index.ts';
import { defineHandler, Rejected } from './handler.ts';
import { requireRecentTimes } from './time.ts';

const ENTITIES = {
  'held_bill.discard': 'held_bill',
  'ticket.cancel_item': 'ticket',
  'ticket.cancel': 'ticket',
} satisfies Record<AuditAppend['action'], string>;

/** ประวัติของเรื่องที่ไม่มีเอกสาร รหัสของสิ่งที่ถูกลบอยู่ใน `entityId` */
export const appendAudit = defineHandler(auditAppendSchema, async (tx, sender, operation) => {
  const { entityId, occurredAt, payload } = operation;
  const { shopId, deviceId } = sender;
  const { action, staffId, ...details } = payload;
  await requireRecentTimes(tx, operation, { occurredAt });
  // ตารางประวัติไม่ผูกกับพนักงาน จึงต้องตรวจเอง
  const { rowCount } = await tx.query('SELECT 1 FROM pos.staff WHERE shop_id = $1 AND id = $2', [
    shopId,
    staffId,
  ]);
  if (!rowCount) throw new Rejected('missing_reference', 'staffId');
  await audit(tx, {
    shopId,
    deviceId,
    staffId,
    action,
    entity: ENTITIES[action],
    entityId,
    after: toJsonNames(details) as object,
    occurredAt,
  });
});
