import { auditAppendSchema } from '@pos/core';
import { audit } from '../account/index.ts';
import { defineHandler, Rejected } from './handler.ts';
import { requireRecentTimes } from './time.ts';

/** ประวัติของเรื่องที่ไม่มีเอกสาร รหัสของสิ่งที่ถูกลบอยู่ใน `entityId` */
export const appendAudit = defineHandler(auditAppendSchema, async (tx, sender, operation) => {
  const { entityId, occurredAt, payload } = operation;
  const { shopId, deviceId } = sender;
  await requireRecentTimes(tx, operation, { occurredAt });
  // ตารางประวัติไม่ผูกกับพนักงาน จึงต้องตรวจเอง
  const { rowCount } = await tx.query('SELECT 1 FROM pos.staff WHERE shop_id = $1 AND id = $2', [
    shopId,
    payload.staffId,
  ]);
  if (!rowCount) throw new Rejected('missing_reference', 'staffId');
  await audit(tx, {
    shopId,
    deviceId,
    staffId: payload.staffId,
    action: payload.action,
    entity: 'held_bill',
    entityId,
    after: { item_count: payload.itemCount, total_satang: payload.totalSatang },
    occurredAt,
  });
});
