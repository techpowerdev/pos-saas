import { randomUUID } from 'node:crypto';
import type { BillInput, OrderCreate, SalesReport } from '@pos/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, createHelpers, startApp } from './account-client.ts';
import {
  addProduct,
  admin,
  bangkokDate,
  createTills,
  daysFromNow,
  now,
  sale,
  send,
  sendOne,
  type Till,
} from './till.ts';

let server: ReturnType<typeof startApp>;
let openTill: () => Promise<Till>;

beforeAll(async () => {
  server = startApp();
  await server.app.ready();
  ({ openTill } = createTills(createHelpers(server)));
});
afterAll(() => server?.close());

async function read(client: Client, query = 'period=today'): Promise<SalesReport> {
  const { status, body } = await client.get(`/v1/reports/sales?${query}`);
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
}
const refusal = async (client: Client, query: string) => {
  const { status, body } = await client.get(`/v1/reports/sales?${query}`);
  return { status, code: body.code, message: body.message };
};

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** `null` คือสินค้าที่ยังไม่ใส่ต้นทุน */
async function product(till: Till, costSatang: number | null, name = 'สินค้าสมมติ') {
  const id = randomUUID();
  await admin(`INSERT INTO pos.products (shop_id, id, name, price_satang) VALUES ($1, $2, $3, 0)`, [
    till.shopId,
    id,
    name,
  ]);
  if (costSatang !== null) {
    await admin(
      `INSERT INTO pos.product_costs (shop_id, product_id, effective_from, cost_satang)
       VALUES ($1, $2, now() - interval '200 days', $3)`,
      [till.shopId, id, costSatang],
    );
  }
  return id;
}

const line = (unitPriceSatang: number): BillInput['lines'][number] => ({
  unitPriceSatang,
  modifiersSatang: 0,
  qtyMilli: 1000,
  taxCategory: 'vat',
});

type Item = { productId: string; satang: number };
/** บิลที่มีรายการตามที่ให้ จ่ายเงินสดถ้าไม่ระบุ */
function bill(
  till: Till,
  items: Item[],
  change: Partial<OrderCreate> = {},
  input: Partial<BillInput> = {},
) {
  const operation = sale(till, {}, { lines: items.map(({ satang }) => line(satang)), ...input });
  const { payload } = operation;
  for (const [index, item] of items.entries()) {
    Object.assign(payload.lines[index] ?? {}, { productId: item.productId });
  }
  if (payload.totalSatang === 0) payload.payments = [];
  Object.assign(payload, change);
  // เครื่องออกใบเสร็จและรับเงินตอนขาย
  payload.document.issuedAt = payload.soldAt;
  payload.payments = payload.payments.map((entry) => ({ ...entry, paidAt: payload.soldAt }));
  return operation;
}
const accept = async (till: Till, operation: ReturnType<typeof bill>) =>
  expect(await sendOne(till, operation)).toMatchObject({ status: 'applied', errorCode: null });

const payment = (
  method: 'cash' | 'transfer',
  amountSatang: number,
  tenderedSatang: number | null,
) =>
  ({
    method,
    amountSatang,
    tenderedSatang,
    confirmedBy: 'staff',
    externalRef: null,
    paidAt: now(),
  }) as const;

/** ร้านและกะเริ่มก่อนบิลเก่าที่จะส่ง */
async function openLongAgo(till: Till) {
  await admin(`UPDATE pos.shops SET created_at = now() - interval '9 days' WHERE id = $1`, [
    till.shopId,
  ]);
  await admin(`UPDATE pos.shifts SET opened_at = now() - interval '9 days' WHERE id = $1`, [
    till.shiftId,
  ]);
}

/** ร้านจด VAT ตั้งแต่ก่อนวันนี้ */
async function registerVat(till: Till) {
  await admin(
    `UPDATE pos.shop_tax_profiles SET vat_registered = true, tax_id = '0000000000001',
       legal_name = 'ร้านสมมติ', address = 'ที่อยู่สมมติ'
     WHERE shop_id = $1`,
    [till.shopId],
  );
}

describe('ตารางตัวอย่างใน spec E1', () => {
  it('1 ไม่จด VAT สองบิล', async () => {
    const till = await openTill();
    await accept(till, bill(till, [{ productId: await product(till, 4500), satang: 12_000 }]));
    await accept(till, bill(till, [{ productId: await product(till, 3000), satang: 8000 }]));
    expect(await read(till.owner)).toMatchObject({
      totalSatang: 20_000,
      billCount: 2,
      averageSatang: 10_000,
      grossProfitSatang: 12_500,
      uncosted: { productCount: 0, totalSatang: 0 },
    });
  });

  it('2 และ 3 จด VAT และบางรายการไม่มีต้นทุน', async () => {
    const till = await openTill();
    await registerVat(till);
    const costed = await product(till, 4000);
    await accept(till, bill(till, [{ productId: costed, satang: 10_700 }], {}, { vatRateBp: 700 }));
    expect(await read(till.owner)).toMatchObject({ totalSatang: 10_700, grossProfitSatang: 6000 });

    const other = await openTill();
    await registerVat(other);
    const items = [
      { productId: await product(other, 4000), satang: 10_700 },
      { productId: await product(other, null), satang: 10_700 },
    ];
    await accept(other, bill(other, items, {}, { vatRateBp: 700 }));
    expect(await read(other.owner)).toMatchObject({
      totalSatang: 21_400,
      grossProfitSatang: 6000,
      uncosted: { productCount: 1, totalSatang: 10_700 },
    });
  });

  it('4 และ 7 จ่ายสองวิธี เงินทอนไม่นับ และไม่มีต้นทุนเลย', async () => {
    const till = await openTill();
    const productId = await product(till, null);
    await accept(
      till,
      bill(till, [{ productId, satang: 17_000 }], {
        payments: [payment('transfer', 10_000, null), payment('cash', 7000, 10_000)],
      }),
    );
    expect(await read(till.owner)).toMatchObject({
      totalSatang: 17_000,
      grossProfitSatang: null,
      payments: [
        { method: 'transfer', amountSatang: 10_000 },
        { method: 'cash', amountSatang: 7000 },
      ],
    });
  });

  it('5 ลดทั้งบิล', async () => {
    const till = await openTill();
    const productId = await product(till, 2000);
    await accept(
      till,
      bill(
        till,
        [{ productId, satang: 5000 }],
        { discountApprovedBy: till.staffId },
        { discount: { type: 'amount', satang: 5000 } },
      ),
    );
    expect(await read(till.owner)).toMatchObject({
      totalSatang: 0,
      billCount: 1,
      averageSatang: 0,
      grossProfitSatang: -2000,
      payments: [],
    });
  });

  it('6 และ 8 เฉลี่ยมีเศษ และไม่มีบิล', async () => {
    const till = await openTill();
    expect(await read(till.owner)).toMatchObject({
      totalSatang: 0,
      billCount: 0,
      averageSatang: null,
      grossProfitSatang: null,
      hours: [],
      payments: [],
      topProducts: [],
      days: [{ date: bangkokDate(now()), billCount: 0, totalSatang: 0, refundSatang: 0 }],
      netSatang: 0,
      refunds: { count: 0, totalSatang: 0, methods: [] },
    });
    const productId = await product(till, null);
    for (const satang of [3000, 3000, 4000])
      await accept(till, bill(till, [{ productId, satang }]));
    expect(await read(till.owner)).toMatchObject({ totalSatang: 10_000, averageSatang: 3333 });
  });
});

describe('ช่วงวันที่และความครบของข้อมูล', () => {
  it('บิลที่ส่งช้าอยู่ในวันที่ขาย และทุกยอดแยกรวมกันได้เท่ายอดขาย', async () => {
    const till = await openTill();
    await openLongAgo(till);
    const a = await product(till, 1000, 'ก');
    const b = await product(till, null, 'ข');
    for (const [days, satang] of [
      [0, 5555],
      [-1, 3333],
      [-6, 1111],
      [-7, 9999],
    ] as const) {
      const soldAt = daysFromNow(days);
      const items = [
        { productId: a, satang },
        { productId: b, satang: 100 },
      ];
      await accept(till, bill(till, items, { soldAt, businessDate: bangkokDate(soldAt) }));
    }
    await admin('UPDATE pos.products SET name = $2 WHERE id = $1', [a, 'ชื่อปัจจุบัน']);

    const week = await read(till.owner, 'period=last_7_days');
    expect(week).toMatchObject({ billCount: 3, totalSatang: 9999 + 300, hours: [] });
    expect(week.days.map((day) => day.totalSatang)).toEqual([1211, 0, 0, 0, 0, 3433, 5655]);
    expect(sum(week.payments.map((entry) => entry.amountSatang))).toBe(week.totalSatang);
    expect(week.topProducts).toEqual([
      expect.objectContaining({ productId: a, name: 'ชื่อปัจจุบัน', qtyMilli: 3000, totalSatang: 9999 }),
      expect.objectContaining({ productId: b, name: 'ข', qtyMilli: 3000, totalSatang: 300 }),
    ]);

    const yesterday = await read(till.owner, 'period=yesterday');
    expect(yesterday).toMatchObject({ from: week.days[5]?.date, billCount: 1, totalSatang: 3433 });
    expect(sum(yesterday.hours.map((hour) => hour.totalSatang))).toBe(3433);

    const day = bangkokDate(daysFromNow(-7));
    expect(await read(till.owner, `from=${day}&to=${day}`)).toMatchObject({
      from: day,
      to: day,
      totalSatang: 10_099,
    });
    const month = await read(till.owner, 'period=this_month');
    expect(month.from).toBe(`${bangkokDate(now()).slice(0, 7)}-01`);
  });

  it('ร้านตัดวันตอนตี 4 บิลหลังเที่ยงคืนอยู่ท้ายวันก่อน', async () => {
    const till = await openTill();
    await admin(`UPDATE pos.shops SET day_cutover = '04:00' WHERE id = $1`, [till.shopId]);
    await openLongAgo(till);
    const productId = await product(till, null);
    const day = bangkokDate(daysFromNow(-3));
    const next = bangkokDate(daysFromNow(-2));
    for (const [at, satang] of [
      [`${day}T22:30:00+07:00`, 1000],
      [`${next}T01:15:00+07:00`, 2000],
      [`${next}T04:00:00+07:00`, 4000],
    ] as const) {
      const soldAt = new Date(at).toISOString();
      const businessDate = satang === 4000 ? next : day;
      await accept(till, bill(till, [{ productId, satang }], { soldAt, businessDate }));
    }
    const report = await read(till.owner, `from=${day}&to=${day}`);
    expect(report).toMatchObject({ billCount: 2, totalSatang: 3000 });
    expect(report.hours).toEqual([
      { hour: 22, totalSatang: 1000 },
      { hour: 23, totalSatang: 0 },
      { hour: 0, totalSatang: 0 },
      { hour: 1, totalSatang: 2000 },
    ]);
  });

  it('บอกจำนวนที่เครื่องยังไม่ได้ส่ง และบิลที่ถูกกักซึ่งไม่รวมในยอด', async () => {
    const till = await openTill();
    const productId = await product(till, null);
    await send(till, [bill(till, [{ productId, satang: 5000 }])], 4);
    const wrong = bill(till, [{ productId, satang: 7000 }], { businessDate: '2020-01-01' });
    expect(await sendOne(till, wrong)).toMatchObject({ status: 'quarantined' });
    await admin('UPDATE pos.devices SET pending_ops = 3 WHERE id = $1', [till.deviceId]);
    const report = await read(till.owner);
    expect(report).toMatchObject({
      billCount: 1,
      totalSatang: 5000,
      registers: [{ id: till.deviceId, pendingOps: 3 }],
      quarantined: { billCount: 1, totalSatang: 7000 },
    });
    expect(Date.parse(report.registers[0]?.lastSeenAt ?? '')).toBeGreaterThan(Date.now() - 60_000);
    expect(Date.parse(report.readAt)).toBeGreaterThan(Date.now() - 60_000);

    // เครื่องที่ถอดแล้วไม่ทำให้เตือนค้างตลอดไป
    await till.owner.post(`/v1/devices/${till.deviceId}/revoke`);
    expect((await read(till.owner)).registers).toEqual([]);
  });

  it.each([
    ['from=2026-01-01&to=2026-04-03', 'ไม่เกิน 92 วัน'],
    ['from=2026-01-02&to=2026-01-01', 'วันเริ่มต้องไม่อยู่หลัง'],
    ['from=2569-01-01&to=2569-01-02', 'ค.ศ.'],
    ['from=2026-01-01', 'ให้ครบ'],
    ['', 'ให้ครบ'],
    ['period=forever', ''],
  ])('ปฏิเสธช่วง "%s"', async (query, message) => {
    const till = await openTill();
    const refused = await refusal(till.owner, query);
    expect(refused).toMatchObject({ status: 400 });
    expect(refused.message).toContain(message);
  });
});

describe('สิทธิ์', () => {
  it('เครื่องขายที่ไม่มีเจ้าของเปิดไม่ได้ และร้านอื่นเห็นแต่ยอดของตัวเอง', async () => {
    const till = await openTill();
    const other = await openTill();
    await accept(till, bill(till, [{ productId: await product(till, null), satang: 5000 }]));
    expect(await refusal(till.client, 'period=today')).toMatchObject({
      status: 401,
      code: 'owner_required',
    });
    const report = await read(other.owner, `period=today&shop_id=${till.shopId}`);
    expect(report).toMatchObject({ billCount: 0, totalSatang: 0, topProducts: [] });
    expect(report.registers.map(({ id }) => id)).toEqual([other.deviceId]);
  });

  it('ค่าสมาชิกหมดแล้วยังดูได้', async () => {
    const till = await openTill();
    await accept(till, bill(till, [{ productId: await product(till, null), satang: 5000 }]));
    await admin(
      `UPDATE pos.entitlements SET paid_until = '2020-01-01', grace_days = 0 WHERE shop_id = $1`,
      [till.shopId],
    );
    expect(await read(till.owner)).toMatchObject({ totalSatang: 5000 });
  });
});

it('ร้านที่มี 500 บิลต่อวันอ่านหนึ่งวันและ 92 วันได้ภายใน 1 วินาที', async () => {
  const till = await openTill();
  const productId = await addProduct(till.shopId);
  // เพิ่มตรงลงตาราง เพราะการส่ง 46,000 บิลผ่าน API ใช้เวลานานเกินไป
  await admin(
    `WITH sold AS (
       INSERT INTO pos.orders (shop_id, id, branch_id, register_id, device_id, shift_id, staff_id,
         channel, sold_at, business_date, items_satang, total_satang, line_count, calc_version,
         payload_hash)
       SELECT s.shop_id, gen_random_uuid(), r.branch_id, r.id, s.device_id, s.id, s.opened_by,
         'counter', d.day + time '09:00' + n * interval '1 minute', d.day::date, 15000, 15000,
         3, 1, ''
       FROM pos.shifts s JOIN pos.registers r ON r.shop_id = s.shop_id AND r.id = s.register_id,
         generate_series($2::timestamp - interval '91 days', $2, interval '1 day') AS d(day),
         generate_series(1, 500) AS n
       WHERE s.id = $1
       RETURNING *
     ), paid AS (
       INSERT INTO pos.payments (shop_id, order_id, seq, method, amount_satang, confirmed_by, paid_at)
       SELECT shop_id, id, 1, 'promptpay', 15000, 'staff', sold_at FROM sold
     )
     INSERT INTO pos.order_items (shop_id, order_id, line_no, product_id, name, sell_by, unit_name,
       unit_price_satang, qty_milli, gross_satang, net_satang, tax_category, track_stock,
       unit_cost_satang)
     SELECT shop_id, id, n, $3, 'สินค้าสมมติ', 'piece', 'ชิ้น', 5000, 1000, 5000, 5000, 'vat',
       false, 2000
     FROM sold, generate_series(1, 3) AS n`,
    [till.shiftId, bangkokDate(now()), productId],
  );
  await admin('ANALYZE pos.orders, pos.order_items, pos.payments');
  // 500 นาทีต่อวันมีนาทีที่ 7 อยู่ 9 ครั้ง จึงคืนวันละ 9 บิล
  await admin(
    `WITH slips AS (
       INSERT INTO pos.refunds (shop_id, id, order_id, register_id, device_id, shift_id, kind, reason,
         staff_id, approved_by, refunded_at, business_date, line_count, total_satang, method,
         payload_hash)
       SELECT shop_id, gen_random_uuid(), id, register_id, device_id, shift_id, 'void', 'wrong_item',
         staff_id, staff_id, sold_at, business_date, 3, total_satang, 'cash', ''
       FROM pos.orders WHERE shop_id = $1 AND extract(minute FROM sold_at) = 7
       RETURNING *
     )
     INSERT INTO pos.refund_items (shop_id, refund_id, order_id, line_no, qty_milli, net_satang, restock)
     SELECT s.shop_id, s.id, s.order_id, i.line_no, i.qty_milli, i.net_satang, false
     FROM slips s JOIN pos.order_items i ON i.shop_id = s.shop_id AND i.order_id = s.order_id`,
    [till.shopId],
  );
  await admin('ANALYZE pos.refunds, pos.refund_items');

  const to = bangkokDate(now());
  const from = bangkokDate(daysFromNow(-91));
  for (const [query, billCount, refundCount] of [
    ['period=today', 500, 9],
    [`from=${from}&to=${to}`, 46_000, 9 * 92],
  ] as const) {
    const start = performance.now();
    const report = await read(till.owner, query);
    const elapsedMs = performance.now() - start;
    console.info(`รายงาน ${billCount} บิลใช้ ${Math.round(elapsedMs)} ms`);
    expect(report).toMatchObject({
      billCount,
      totalSatang: billCount * 15_000,
      refunds: { count: refundCount, totalSatang: refundCount * 15_000 },
      // ของที่คืนไม่กลับเข้าสต๊อก จึงเสียทั้งยอดขาย
      grossProfitSatang: billCount * 9000 - refundCount * 15_000,
    });
    expect(elapsedMs).toBeLessThan(1000);
  }
});
