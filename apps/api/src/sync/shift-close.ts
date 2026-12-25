import { cashDifference, expectedCash, shiftCloseSchema } from '@pos/core';
import { audit } from '../account/index.ts';
import type { ShopTransaction } from '../platform/index.ts';
import { defineHandler, Rejected, type Sender } from './handler.ts';
import { requireRecentTimes } from './time.ts';

type Shift = {
  opening_float_satang: string;
  time_ok: boolean;
  cash_satang: string;
  cash_refunds_satang: string;
  pay_in_satang: string;
  pay_out_satang: string;
};

/** กะเป็นของเครื่อง (ADR B5-01) เครื่องอื่นหรือร้านอื่นจึงปิดแทนไม่ได้ */
async function findShift(
  tx: ShopTransaction,
  { shopId, deviceId }: Sender,
  shiftId: string,
  closedAt: string,
): Promise<Shift> {
  const { rows } = await tx.query<Shift>(
    `SELECT s.opening_float_satang::text,
       -- เผื่อร้านแก้นาฬิกากลางกะ
       $4::timestamptz >= s.opened_at - interval '1 day' AS time_ok,
       (SELECT coalesce(sum(p.amount_satang), 0)::text
        FROM pos.orders o JOIN pos.payments p ON p.shop_id = o.shop_id AND p.order_id = o.id
        WHERE o.shop_id = s.shop_id AND o.shift_id = s.id AND p.method = 'cash') AS cash_satang,
       -- กะที่คืน ไม่ใช่กะที่ขาย
       (SELECT coalesce(sum(total_satang), 0)::text FROM pos.refunds
        WHERE shop_id = s.shop_id AND shift_id = s.id AND method = 'cash') AS cash_refunds_satang,
       m.pay_in_satang, m.pay_out_satang
     FROM pos.shifts s CROSS JOIN LATERAL (
       SELECT coalesce(sum(amount_satang) FILTER (WHERE kind = 'pay_in'), 0)::text AS pay_in_satang,
              coalesce(sum(amount_satang) FILTER (WHERE kind = 'pay_out'), 0)::text AS pay_out_satang
       FROM pos.cash_movements WHERE shop_id = s.shop_id AND shift_id = s.id) m
     WHERE s.shop_id = $1 AND s.id = $2 AND s.device_id = $3`,
    [shopId, shiftId, deviceId, closedAt],
  );
  if (!rows[0]) throw new Rejected('missing_reference', 'shiftId');
  return rows[0];
}

export const closeShift = defineHandler(shiftCloseSchema, async (tx, sender, operation) => {
  const { entityId: shiftId, payload, waived } = operation;
  const { shopId, deviceId } = sender;
  const { closedBy, closedAt, countedSatang, expectedSatang, reason } = payload;
  await requireRecentTimes(tx, operation, { closedAt });
  const shift = await findShift(tx, sender, shiftId, closedAt);
  if (!shift.time_ok && !waived.includes('wrong_time')) throw new Rejected('wrong_time', 'shiftId');
  await tx.query(
    `INSERT INTO pos.shift_closings
       (shop_id, shift_id, closed_by, closed_at, counted_satang, expected_satang, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [shopId, shiftId, closedBy, closedAt, countedSatang, expectedSatang, reason],
  );
  // ไม่ตรงได้เมื่อมีบิลถูกกัก จึงรับตามที่เครื่องคิด และให้เจ้าของเห็นทั้งสองยอด (ADR D2-01)
  const systemExpectedSatang = expectedCash({
    openingFloatSatang: Number(shift.opening_float_satang),
    cashSalesSatang: Number(shift.cash_satang),
    cashRefundsSatang: Number(shift.cash_refunds_satang),
    payInSatang: Number(shift.pay_in_satang),
    payOutSatang: Number(shift.pay_out_satang),
  });
  await audit(tx, {
    shopId,
    deviceId,
    staffId: closedBy,
    action: 'shift.close',
    entity: 'shift',
    entityId: shiftId,
    after: {
      counted_satang: countedSatang,
      expected_satang: expectedSatang,
      difference_satang: cashDifference(payload),
      reason,
      count_times: payload.countTimes,
      first_counted_satang: payload.firstCountedSatang,
      first_expected_satang: payload.firstExpectedSatang,
      ...(systemExpectedSatang !== expectedSatang && {
        system_expected_satang: systemExpectedSatang,
      }),
    },
    occurredAt: closedAt,
  });
});
