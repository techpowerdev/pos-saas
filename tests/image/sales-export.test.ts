import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { fromJsonNames, type SalesExport, type SalesReport, salesExportSchema } from '@pos/core';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { createExportFile } from '../../apps/web/src/shift-report/export-file.ts';
import { type Client, createHelpers, startApp } from './account-client.ts';
import { closing, moving, one, ready, refunding } from './shift-operations.ts';
import {
  addProduct,
  admin,
  createTills,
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

async function read(client: Client, query = 'period=today'): Promise<SalesExport> {
  const { status, body } = await client.get(`/v1/reports/export?${query}`);
  expect(status, JSON.stringify(body).slice(0, 300)).toBe(200);
  return salesExportSchema.parse(body);
}
const accept = async (till: Till, operations: Send[]) => {
  const { results } = await send(till, operations);
  for (const result of results) expect(result).toMatchObject({ status: 'applied' });
};
const sell = (till: Till, ...satang: number[]) =>
  sale(
    till,
    {},
    {
      lines: satang.map((unitPriceSatang) => ({
        unitPriceSatang,
        modifiersSatang: 0,
        qtyMilli: 1000,
        taxCategory: 'vat',
      })),
    },
  );
const sum = <Row>(rows: readonly Row[], value: (row: Row) => number) =>
  rows.reduce((total, row) => total + value(row), 0);

/** ยอดทุกแผ่นต้องเท่ากับยอดบนหน้ารายงาน */
function expectBalanced({ report, dayProfits, bills, refunds, shifts }: SalesExport) {
  expect(bills).toHaveLength(report.billCount);
  expect(sum(bills, (bill) => bill.totalSatang)).toBe(report.totalSatang);
  expect(refunds).toHaveLength(report.refunds.count);
  expect(sum(refunds, (refund) => refund.totalSatang)).toBe(report.refunds.totalSatang);
  expect(sum(dayProfits, (day) => day.grossProfitSatang ?? 0)).toBe(report.grossProfitSatang ?? 0);
  for (const bill of bills) {
    expect(sum(bill.lines, (line) => line.netSatang)).toBe(bill.totalSatang);
    expect(sum(bill.payments, (payment) => payment.amountSatang)).toBe(bill.totalSatang);
    expect(bill.grossSatang - bill.discountSatang + bill.serviceChargeSatang).toBe(
      bill.totalSatang,
    );
    expect(sum(bill.lines, (line) => line.serviceChargeSatang)).toBe(bill.serviceChargeSatang);
  }
  for (const { method, amountSatang } of report.payments) {
    const paid = bills.flatMap((bill) => bill.payments).filter((entry) => entry.method === method);
    expect(sum(paid, (payment) => payment.amountSatang)).toBe(amountSatang);
  }
  for (const day of report.days) {
    const sold = bills.filter((bill) => bill.businessDate === day.date);
    expect(sum(sold, (bill) => bill.totalSatang)).toBe(day.totalSatang);
  }
  expect(sum(shifts, (shift) => shift.billCount)).toBe(report.billCount);
}

let till: Till;
beforeEach(async () => {
  till = await ready(await openTill());
});

it('มีบิล รายการ ใบคืน กะ และเงินเข้า-ออกครบ และยอดเท่าหน้ารายงาน', async () => {
  const bill = sell(till, 6500, 5500);
  await accept(till, [
    bill,
    refunding(till, bill, [one]),
    moving(till, { reason: 'other', note: 'ค่าส่งของ' }),
    closing(till, { countedSatang: 85_000, expectedSatang: 85_500, reason: 'wrong_change' }),
  ]);
  const data = await read(till.owner);
  const { body: report } = await till.owner.get('/v1/reports/sales?period=today');
  expect({ ...data.report, readAt: '' }).toEqual({ ...(report as SalesReport), readAt: '' });
  expectBalanced(data);
  expect(data).toMatchObject({ shopName: 'ร้านสมมติ', timeZone: 'Asia/Bangkok' });
  const [sold] = data.bills;
  expect(sold).toMatchObject({
    receiptNo: `R01A-${String(bill.seq).padStart(6, '0')}`,
    registerName: 'จุดคิดเงิน 1',
    vatSatang: null,
    totalSatang: 12_000,
    payments: [{ method: 'cash', amountSatang: 12_000 }],
  });
  expect(sold?.lines.map(({ unitPriceSatang }) => unitPriceSatang)).toEqual([6500, 5500]);
  expect(data.refunds).toMatchObject([
    {
      documentNo: expect.stringMatching(/^V01A-\d{6}$/),
      receiptNo: sold?.receiptNo,
      totalSatang: 6500,
      items: [{ name: sold?.lines[0]?.name, qtyMilli: 1000 }],
    },
  ]);
  expect(data.shifts).toMatchObject([
    { id: till.shiftId, closing: { countedSatang: 85_000, reason: 'wrong_change' } },
  ]);
  expect(data.shifts[0]?.openedAt).toBe(sold?.shiftOpenedAt);
  expect(data.movements).toMatchObject([
    { kind: 'pay_out', amountSatang: 20_000, reason: 'other', note: 'ค่าส่งของ' },
  ]);
});

it('ส่วนลด ตัวเลือก และ VAT อยู่ในบิลและรายการ', async () => {
  await admin(
    `UPDATE pos.shop_tax_profiles SET vat_registered = true, tax_id = '0000000000001',
       legal_name = 'ร้านสมมติ', address = 'ที่อยู่สมมติ'
     WHERE shop_id = $1`,
    [till.shopId],
  );
  const bill = sale(
    till,
    { discountApprovedBy: till.staffId },
    {
      vatRateBp: 700,
      discount: { type: 'amount', satang: 1000 },
      lines: [
        { unitPriceSatang: 5000, modifiersSatang: 1000, qtyMilli: 2000, taxCategory: 'vat' },
        { unitPriceSatang: 3000, modifiersSatang: 0, qtyMilli: 1000, taxCategory: 'vat' },
      ],
    },
  );
  Object.assign(bill.payload.lines[0] ?? {}, {
    modifiers: [{ name: 'เพิ่มช็อต', priceSatang: 1000 }],
  });
  await accept(till, [bill]);
  const data = await read(till.owner);
  expectBalanced(data);
  expect(data.bills).toMatchObject([
    { grossSatang: 15_000, discountSatang: 1000, totalSatang: 14_000, vatSatang: 916 },
  ]);
  const [first, second] = data.bills[0]?.lines ?? [];
  expect(first).toMatchObject({ modifiers: ['เพิ่มช็อต'], qtyMilli: 2000, unitPriceSatang: 6000 });
  expect(second).toMatchObject({ modifiers: [], unitPriceSatang: 3000 });
  expect((first?.discountSatang ?? 0) + (second?.discountSatang ?? 0)).toBe(1000);
});

it('ค่าบริการอยู่ในบิล รายการ และยอดรวม แต่ไม่อยู่ในยอดของสินค้า และคืนเงินได้ครบ', async () => {
  const lines = [48_500, 9900].map((unitPriceSatang) => ({
    unitPriceSatang,
    modifiersSatang: 0,
    qtyMilli: 1000,
    taxCategory: 'vat' as const,
  }));
  const discount = { type: 'percent', bp: 500 } as const;
  const bill = sale(
    till,
    { discountApprovedBy: till.staffId },
    { lines, discount, serviceChargeBp: 1000 },
  );
  await accept(till, [bill]);
  const data = await read(till.owner);
  expectBalanced(data);
  const { itemsSatang, billDiscountSatang, serviceChargeSatang, totalSatang } = bill.payload;
  expect(serviceChargeSatang).toBe(5548);
  expect(data.report.serviceChargeSatang).toBe(serviceChargeSatang);
  expect(sum(data.report.topProducts, (product) => product.totalSatang)).toBe(
    itemsSatang - billDiscountSatang,
  );
  await accept(till, [refunding(till, bill, [one, { lineNo: 2, qtyMilli: 1000 }])]);
  const after = await read(till.owner);
  expect(after.report).toMatchObject({ netSatang: 0, refunds: { totalSatang } });
});

it('บิลและใบคืนเข้ามาระหว่างส่งออก ยอดทุกส่วนยังตรงกัน', async () => {
  let isSelling = true;
  const selling = (async () => {
    for (let round = 0; round < 25; round += 1) {
      const bill = sell(till, 5000 + round, 1000);
      await accept(till, [bill, refunding(till, bill, [one])]);
    }
    isSelling = false;
  })();
  const counts = new Set<number>();
  while (isSelling) {
    const data = await read(till.owner);
    expectBalanced(data);
    counts.add(data.report.billCount);
  }
  await selling;
  // ถ้าอ่านไม่ทันระหว่างขาย ข้อนี้ไม่ได้ทดสอบอะไร
  expect(counts.size).toBeGreaterThan(2);
});

it('คนขายเรียกไม่ได้ ร้านอื่นมองไม่เห็น และค่าสมาชิกหมดแล้วยังส่งออกได้', async () => {
  await accept(till, [sell(till, 5000)]);
  expect((await till.client.get('/v1/reports/export?period=today')).status).toBe(401);
  const other = await openTill();
  expect(await read(other.owner)).toMatchObject({ bills: [], refunds: [], movements: [] });
  await admin(
    `UPDATE pos.entitlements SET paid_until = now() - interval '60 days' WHERE shop_id = $1`,
    [till.shopId],
  );
  expect((await read(till.owner)).bills).toHaveLength(1);
  expect((await till.owner.get('/v1/reports/export?from=2026-01-01&to=2026-12-01')).status).toBe(
    400,
  );
});

/** ใส่บิลย้อนหลังลงฐานข้อมูลตรง ๆ บิลละ 2 หรือ 3 รายการ */
async function addBills(big: Till, productId: string, billCount: number) {
  const rows = await admin<{ id: string }>(
    `SELECT id FROM pos.doc_series WHERE device_id = $1 AND doc_type = 'receipt'`,
    [big.deviceId],
  );
  await admin(
    `WITH added AS (
       INSERT INTO pos.orders
         (shop_id, id, branch_id, register_id, device_id, shift_id, staff_id, channel, sold_at,
          business_date, items_satang, total_satang, line_count, calc_version, payload_hash)
       SELECT $1, gen_random_uuid(), r.branch_id, r.id, $2, $3, $4, 'counter', now(),
              (now() AT TIME ZONE 'Asia/Bangkok')::date - b % 90, 5000 * (2 + b % 2),
              5000 * (2 + b % 2), 2 + b % 2, 1, b::text
       FROM generate_series(1, $5::int) b CROSS JOIN pos.registers r WHERE r.shop_id = $1
       RETURNING id, sold_at, business_date, total_satang, line_count, payload_hash),
     items AS (
       INSERT INTO pos.order_items
         (shop_id, order_id, line_no, product_id, name, sell_by, unit_name, unit_price_satang,
          qty_milli, gross_satang, net_satang, tax_category, track_stock)
       SELECT $1, id, n, $6, 'กาแฟเย็นสมมติ', 'piece', 'แก้ว', 5000, 1000, 5000, 5000, 'vat', false
       FROM added CROSS JOIN LATERAL generate_series(1, line_count) n),
     papers AS (
       INSERT INTO pos.documents
         (shop_id, id, series_id, doc_no, doc_type, order_id, tax_profile_id, issued_at, business_date)
       SELECT $1, gen_random_uuid(), $7, 1000000 + payload_hash::int, 'receipt', id, $8, sold_at,
              business_date FROM added)
     INSERT INTO pos.payments
       (shop_id, order_id, seq, method, amount_satang, confirmed_by, paid_at)
     SELECT $1, id, 1, 'transfer', total_satang, 'staff', sold_at FROM added`,
    [
      big.shopId,
      big.deviceId,
      big.shiftId,
      big.staffId,
      billCount,
      productId,
      rows[0]?.id,
      big.taxProfileId,
    ],
  );
}

it('20,000 บิลที่มี 50,000 รายการได้ไฟล์ใน 10 วินาที และเกินเพดานแล้วบอกให้เลือกช่วงสั้นลง', async () => {
  const openBigShop = async () => {
    const shop = await helpers.openShop();
    const productId = await addProduct(shop.shopId);
    return { productId, big: await prepareTill(shop, productId) };
  };
  // สถิติมีแต่ร้านอื่นที่ใหญ่ ร้านนี้จึงดูเหมือนแทบไม่มีบิล เป็นกรณีที่แผนของคำสั่งช้าที่สุด
  const other = await openBigShop();
  await addBills(other.big, other.productId, 20_000);
  const { big, productId } = await openBigShop();
  await admin('ANALYZE');
  await addBills(big, productId, 20_000);
  const { body: week } = await big.owner.get('/v1/reports/sales?period=today');
  const from = new Date(Date.parse((week as SalesReport).to) - 91 * 86_400_000);
  const url = `/v1/reports/export?from=${from.toISOString().slice(0, 10)}&to=${(week as SalesReport).to}`;

  const started = performance.now();
  const response = await running.app.inject({
    url,
    headers: {
      cookie: [...big.owner.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      'accept-encoding': 'gzip, br',
    },
  });
  expect(response.statusCode).toBe(200);
  expect(response.headers['content-encoding']).toBe('gzip');
  const json = gunzipSync(response.rawPayload).toString();
  const served = performance.now();
  const data = salesExportSchema.parse(fromJsonNames(JSON.parse(json)));
  const file = await createExportFile(data);
  const ended = performance.now();
  const seconds = (ms: number) => (ms / 1000).toFixed(1);
  const megabytes = (bytes: number) => (bytes / 1e6).toFixed(1);
  console.log(
    `เซิร์ฟเวอร์ ${seconds(served - started)} วินาที ทำไฟล์ ${seconds(ended - served)} วินาที`,
    `ส่ง ${megabytes(response.rawPayload.length)} MB จาก ${megabytes(json.length)} MB ไฟล์ ${megabytes(file?.size ?? 0)} MB`,
  );
  expect(data.bills).toHaveLength(20_000);
  expect(sum(data.bills, ({ lines }) => lines.length)).toBe(50_000);
  expect(ended - started).toBeLessThan(10_000);

  big.shiftId = randomUUID();
  await accept(big, [shiftOpen(big), sell(big, 5000)]);
  const refused = await big.owner.get(url);
  expect(refused).toMatchObject({ status: 409, body: { code: 'export_too_large' } });
  expect(refused.body.message).toMatch(/^ช่วงนี้มี 20,001 บิล 50,001 รายการ/);
});
