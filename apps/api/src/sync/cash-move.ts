import { cashMoveSchema } from '@pos/core';
import { audit } from '../account/index.ts';
import { defineHandler, Rejected } from './handler.ts';
import { requireRecentTimes } from './time.ts';

/** เงินเข้าหรือออกจากลิ้นชักหนึ่งรายการ กะที่ปิดแล้วยังรับได้ เพราะรายการอาจถูกกักไว้ก่อน */
export const moveCash = defineHandler(cashMoveSchema, async (tx, sender, operation) => {
  const { entityId: id, occurredAt, payload, waived } = operation;
  const { shopId, deviceId } = sender;
  const { shiftId, staffId, kind, amountSatang, reason, note, afterCount } = payload;
  await requireRecentTimes(tx, operation, { occurredAt });
  const { rows } = await tx.query<{ time_ok: boolean }>(
    // กะเป็นของเครื่อง (ADR B5-01) และเผื่อร้านแก้นาฬิกากลางกะ
    `SELECT $4::timestamptz >= opened_at - interval '1 day' AS time_ok
     FROM pos.shifts WHERE shop_id = $1 AND id = $2 AND device_id = $3`,
    [shopId, shiftId, deviceId, occurredAt],
  );
  const shift = rows[0];
  if (!shift) throw new Rejected('missing_reference', 'shiftId');
  if (!shift.time_ok && !waived.includes('wrong_time')) throw new Rejected('wrong_time', 'shiftId');
  await tx.query(
    `INSERT INTO pos.cash_movements
       (shop_id, id, shift_id, staff_id, kind, amount_satang, reason, note, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [shopId, id, shiftId, staffId, kind, amountSatang, reason, note, occurredAt],
  );
  await audit(tx, {
    shopId,
    deviceId,
    staffId,
    action: `cash.${kind}`,
    entity: 'cash_movement',
    entityId: id,
    after: { amount_satang: amountSatang, reason, note, after_count: afterCount },
    occurredAt,
  });
});
