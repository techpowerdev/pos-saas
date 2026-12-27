import { randomUUID } from 'node:crypto';
import type { ShiftDetail, ShiftList, ShiftSummary } from '@pos/core';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { type Client, createHelpers, startApp } from './account-client.ts';
import { closing, moving, one, ready, refunding } from './shift-operations.ts';
import {
  addProduct,
  admin,
  bangkokDate,
  createTills,
  daysFromNow,
  now,
  type Send,
  sale,
  send,
  shiftOpen,
  type Till,
} from './till.ts';

const running = startApp();
const helpers = createHelpers(running);
const { openTill, prepareTill } = createTills(helpers);
afterAll(running.close);

async function list(client: Client, query = 'period=today'): Promise<ShiftList> {
  const { status, body } = await client.get(`/v1/reports/shifts?${query}`);
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
}
async function detail(client: Client, shiftId: string): Promise<ShiftDetail> {
  const { status, body } = await client.get(`/v1/reports/shifts/${shiftId}`);
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
}
const only = async (till: Till): Promise<ShiftSummary> => {
  const { shifts } = await list(till.owner);
  expect(shifts).toHaveLength(1);
  return shifts[0] as ShiftSummary;
};
const accept = async (till: Till, operations: Send[]) => {
  const { results } = await send(till, operations);
  for (const result of results) expect(result).toMatchObject({ status: 'applied' });
};
const cashSale = (till: Till, satang: number) =>
  sale(
    till,
    {},
    {
      lines: [{ unitPriceSatang: satang, modifiersSatang: 0, qtyMilli: 1000, taxCategory: 'vat' }],
    },
  );

let till: Till;
beforeEach(async () => {
  till = await ready(await openTill());
});

/** ขายเงินสด 270.00 คืน 65.00 เงินเข้า 100.00 และเงินออก 200.00 ตามตารางใน spec E1 */
async function trade() {
  const bills = [cashSale(till, 6500), cashSale(till, 20_500)] as const;
  await accept(till, [
    ...bills,
    refunding(till, bills[0], [one]),
    moving(till, { kind: 'pay_in', amountSatang: 10_000, reason: 'add_change' }),
    moving(till, { afterCount: true }),
  ]);
  return bills;
}

describe('ตารางตัวอย่างกะใน spec E1', () => {
  it('1 และ 2 ครบพอดี และบอกผลการนับครั้งแรก', async () => {
    await trade();
    const counted = { countedSatang: 110_500, expectedSatang: 110_500 };
    await accept(till, [closing(till, { ...counted, countTimes: 2, firstCountedSatang: 105_500 })]);
    const shift = await only(till);
    expect(shift).toMatchObject({
      id: till.shiftId,
      registerName: 'จุดคิดเงิน 1',
      isDeviceRevoked: false,
      billCount: 2,
      totalSatang: 27_000,
      payments: [{ method: 'cash', amountSatang: 27_000 }],
      openingFloatSatang: 100_000,
      cashSalesSatang: 27_000,
      cashRefundsSatang: 6500,
      payInSatang: 10_000,
      payOutSatang: 20_000,
      serverExpectedSatang: 110_500,
      closing: { ...counted, reason: null, countTimes: 2, firstDifferenceSatang: -5000 },
    });
  });

  it('3 บิลที่ถูกกักอยู่ในเอกสารปิดกะ แต่ไม่อยู่ในยอดของเซิร์ฟเวอร์', async () => {
    await trade();
    const held = cashSale(till, 5000);
    held.payload.lines = held.payload.lines.map((line) => ({ ...line, productId: randomUUID() }));
    expect((await send(till, [held])).results[0]).toMatchObject({ status: 'quarantined' });
    await accept(till, [closing(till, { countedSatang: 115_500, expectedSatang: 115_500 })]);
    expect(await only(till)).toMatchObject({
      billCount: 2,
      serverExpectedSatang: 110_500,
      closing: { expectedSatang: 115_500, countTimes: 1, firstDifferenceSatang: 0 },
    });
  });

  it('4 กะที่ยังไม่ปิดมียอดถึงตอนนี้ และบอกเมื่อเครื่องถูกถอด', async () => {
    await trade();
    const open = { serverExpectedSatang: 110_500, closing: null };
    expect(await only(till)).toMatchObject({ ...open, isDeviceRevoked: false });
    await till.owner.post(`/v1/devices/${till.deviceId}/revoke`);
    expect(await only(till)).toMatchObject({ ...open, isDeviceRevoked: true });
  });
});

it('รายละเอียดมีใบคืนและเงินเข้า-ออกของกะ พร้อมคนทำและผู้อนุมัติ', async () => {
  const [bill] = await trade();
  const { shift, refunds, movements } = await detail(till.owner, till.shiftId);
  expect(shift).toEqual(await only(till));
  expect(refunds).toMatchObject([
    {
      documentNo: expect.stringMatching(/^V01A-\d{6}$/),
      receiptNo: `R01A-${String(bill.seq).padStart(6, '0')}`,
      method: 'cash',
      reason: 'changed_mind',
      totalSatang: 6500,
    },
  ]);
  expect(refunds[0]?.staffName).toBe(shift.openedByName);
  expect(refunds[0]?.approverName).toBe(shift.openedByName);
  expect(movements).toHaveLength(2);
  expect(movements).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'pay_in', amountSatang: 10_000, afterCount: false }),
      expect.objectContaining({ kind: 'pay_out', amountSatang: 20_000, afterCount: true }),
    ]),
  );
});

it('ใบคืนนับในกะที่คืน แม้บิลขายในกะอื่น และวิธีโอนไม่หักจากลิ้นชัก', async () => {
  const bill = cashSale(till, 10_000);
  await accept(till, [bill, closing(till, { countedSatang: 110_000, expectedSatang: 110_000 })]);
  const first = till.shiftId;
  till.shiftId = randomUUID();
  await accept(till, [shiftOpen(till), refunding(till, bill, [one], { method: 'transfer' })]);
  const { shifts } = await list(till.owner);
  // ใหม่สุดก่อน
  expect(shifts.map(({ id }) => id)).toEqual([till.shiftId, first]);
  expect(shifts).toMatchObject([
    { billCount: 0, payments: [], cashRefundsSatang: 0, serverExpectedSatang: 100_000 },
    { billCount: 1, cashRefundsSatang: 0, serverExpectedSatang: 110_000 },
  ]);
  expect((await detail(till.owner, till.shiftId)).refunds).toHaveLength(1);
  expect((await detail(till.owner, first)).refunds).toEqual([]);
});

it('กะอยู่ในวันที่ขายของเวลาเปิด และบอกกะที่ค้างจากก่อนช่วง', async () => {
  const openAt = (at: string) =>
    admin('UPDATE pos.shifts SET opened_at = $2 WHERE id = $1', [till.shiftId, at]);
  await admin(`UPDATE pos.shops SET day_cutover = '04:00' WHERE id = $1`, [till.shopId]);
  const day = bangkokDate(daysFromNow(-10));
  const next = bangkokDate(daysFromNow(-9));
  const on = (date: string) => list(till.owner, `from=${date}&to=${date}`);

  await openAt(`${next}T03:59:00+07:00`);
  expect((await on(day)).shifts).toHaveLength(1);
  const later = await on(next);
  expect(later.shifts).toEqual([]);
  expect(later.openBefore).toEqual({
    count: 1,
    oldestOpenedAt: new Date(`${next}T03:59:00+07:00`).toISOString(),
  });
  expect((await on(day)).openBefore).toEqual({ count: 0, oldestOpenedAt: null });

  await openAt(`${next}T04:00:00+07:00`);
  expect((await on(day)).shifts).toEqual([]);
  expect((await on(next)).shifts).toHaveLength(1);

  await accept(till, [closing(till)]);
  expect((await list(till.owner)).openBefore.count).toBe(0);
});

it('บอกกะที่ลงวันที่เปิดไว้ในอนาคต ทั้งที่ปิดแล้วและยังไม่ปิด', async () => {
  const none = { count: 0, firstOpenedAt: null };
  const openAt = (at: string) =>
    admin('UPDATE pos.shifts SET opened_at = $2 WHERE id = $1', [till.shiftId, at]);
  const today = await list(till.owner);
  expect(today.futureShifts).toEqual(none);
  // กะของวันนี้ไม่ใช่อนาคต แม้ดูช่วงก่อนหน้า
  expect((await list(till.owner, 'period=yesterday')).futureShifts).toEqual(none);

  const day = bangkokDate(daysFromNow(40));
  const at = new Date(`${day}T09:00:00+07:00`).toISOString();
  await openAt(at);
  for (const period of ['today', 'yesterday', 'last_7_days', 'this_month']) {
    const shown = await list(till.owner, `period=${period}`);
    expect(shown.shifts).toEqual([]);
    expect(shown.futureShifts, period).toEqual({ count: 1, firstOpenedAt: at });
  }
  const chosen = await list(till.owner, `from=${day}&to=${day}`);
  expect(chosen.shifts).toHaveLength(1);
  expect(chosen.futureShifts).toEqual(none);

  // ปิดก่อนเวลาเปิดไม่ได้ จึงเลื่อนเวลาเปิดหลังปิดแล้ว
  await openAt(daysFromNow(-1));
  await accept(till, [closing(till)]);
  await openAt(at);
  expect((await list(till.owner)).futureShifts.count).toBe(1);
  const other = await openTill();
  expect((await list(other.owner)).futureShifts).toEqual(none);
});

it('คนขายเรียกไม่ได้ ร้านอื่นมองไม่เห็น และช่วงที่ผิดถูกปฏิเสธ', async () => {
  const other = await openTill();
  expect((await list(other.owner)).shifts.map(({ id }) => id)).toEqual([other.shiftId]);
  expect(await other.owner.get(`/v1/reports/shifts/${till.shiftId}`)).toMatchObject({
    status: 404,
    body: { code: 'shift_not_found' },
  });
  for (const path of ['?period=today', `/${till.shiftId}`]) {
    expect((await till.client.get(`/v1/reports/shifts${path}`)).status).toBe(401);
  }
  for (const query of ['', 'from=2026-12-02&to=2026-12-01', 'from=2026-01-01&to=2026-12-01']) {
    expect((await till.owner.get(`/v1/reports/shifts?${query}`)).status).toBe(400);
  }
});

it('ค่าสมาชิกหมดแล้วยังดูได้', async () => {
  await admin(
    `UPDATE pos.entitlements SET paid_until = now() - interval '60 days' WHERE shop_id = $1`,
    [till.shopId],
  );
  expect((await list(till.owner)).shifts).toHaveLength(1);
});

it('สองจุดคิดเงินแยกกะกัน และ 92 วันที่มี 46,000 บิลเปิดได้ใน 2 วินาที', async () => {
  const shop = await helpers.openShop();
  const productId = await addProduct(shop.shopId);
  const big = await prepareTill(shop, productId);
  // สถิติเก่ากว่าข้อมูลจริงมาก เป็นกรณีที่แผนของคำสั่งช้าที่สุด
  await admin('ANALYZE');
  await admin(
    `INSERT INTO pos.shifts (shop_id, id, register_id, device_id, opened_by, opened_at, opening_float_satang)
     SELECT $1, gen_random_uuid(), $2, $3, $4, now() - n * interval '12 hours', 100000
     FROM generate_series(1, 182) n`,
    [big.shopId, big.registerId, big.deviceId, big.staffId],
  );
  await admin(
    `WITH shift AS (SELECT id, opened_at, row_number() OVER (ORDER BY opened_at) - 1 AS n
                    FROM pos.shifts WHERE shop_id = $1),
     added AS (
       INSERT INTO pos.orders
         (shop_id, id, branch_id, register_id, device_id, shift_id, staff_id, channel, sold_at,
          business_date, items_satang, total_satang, line_count, calc_version, payload_hash)
       SELECT $1, gen_random_uuid(), r.branch_id, r.id, $2, s.id, $3, 'counter', s.opened_at,
              s.opened_at::date, 5000, 5000, 1, 1, 'x'
       FROM generate_series(1, 46000) b JOIN shift s ON s.n = b % 183
       CROSS JOIN pos.registers r WHERE r.shop_id = $1
       RETURNING id, sold_at),
     items AS (
       INSERT INTO pos.order_items
         (shop_id, order_id, line_no, product_id, name, sell_by, unit_name, unit_price_satang,
          qty_milli, gross_satang, net_satang, tax_category, track_stock)
       SELECT $1, id, 1, $4, 'สมมติ', 'piece', 'ชิ้น', 5000, 1000, 5000, 5000, 'vat', false FROM added)
     INSERT INTO pos.payments
       (shop_id, order_id, seq, method, amount_satang, confirmed_by, paid_at)
     SELECT $1, id, 1, 'transfer', 5000, 'staff', sold_at FROM added`,
    [big.shopId, big.deviceId, big.staffId, productId],
  );
  const range = `from=${bangkokDate(daysFromNow(-91))}&to=${bangkokDate(now())}`;
  const started = performance.now();
  const { shifts } = await list(big.owner, range);
  const elapsedMs = performance.now() - started;
  expect(shifts.length).toBeGreaterThan(180);
  expect(shifts.reduce((total, { billCount }) => total + billCount, 0)).toBeGreaterThan(45_000);
  console.log(`รายงานกะ 92 วัน ${Math.round(elapsedMs)} ms`);
  expect(elapsedMs).toBeLessThan(2000);
});
