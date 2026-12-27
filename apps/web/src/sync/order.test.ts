import { calculateBill, orderCreateSchema, receivePayment, verifyBill } from '@pos/core';
import { describe, expect, it } from 'vitest';
import { testId } from '../storage-test-data.ts';
import { EMPTY_CART } from './cart.ts';
import type { Cart, CartLine } from './database.ts';
import { buildOrder, type Checkout } from './order.ts';

type Context = Parameters<typeof buildOrder>[1];
type Method = Parameters<typeof receivePayment>[0]['method'];

const soldAt = '2026-12-25T03:00:00.000Z';
const latte: CartLine = {
  id: 7,
  productId: testId(6, 1),
  name: 'ลาเต้',
  sellBy: 'piece',
  unitName: 'แก้ว',
  taxCategory: 'vat',
  unitPriceSatang: 6500,
  modifiers: [{ id: testId(11, 1), name: 'ไข่มุก', priceSatang: 1000 }],
  modifiersSatang: 1000,
  qtyMilli: 2000,
  trackStock: false,
};
const onion: CartLine = {
  id: 9,
  productId: testId(6, 2),
  name: 'หอมแดง',
  sellBy: 'weight',
  unitName: 'กก.',
  taxCategory: 'exempt',
  unitPriceSatang: 8000,
  modifiersSatang: 0,
  qtyMilli: 855,
};
const profile = (day: string, vatRegistered: boolean, n: number) => ({
  id: testId(8, n),
  rev: n,
  effectiveFrom: day,
  vatRegistered,
  legalName: null,
  taxId: null,
  address: null,
  createdAt: `${day}T00:00:00Z`,
});
const context: Context = {
  vatRates: [{ effectiveFrom: '2026-01-01', rateBp: 700 }],
  taxProfiles: [profile('2026-01-01', false, 1), profile('2026-10-01', true, 2)],
  shop: {
    id: testId(2, 1),
    rev: 1,
    name: 'ร้านสมมติ',
    businessType: 'cafe',
    modules: {},
    settings: {},
    timezone: 'Asia/Bangkok',
    dayCutover: '04:00:00',
  },
  shiftId: testId(13, 1),
  queueNo: '12',
  document: { seriesId: testId(5, 1), docType: 'receipt', prefix: 'R01A', docNo: 5 },
  tracksStock: () => true,
};

/** ลูกค้าจ่ายตามลำดับ ยอดละวิธี */
function checkoutOf(
  values: Partial<Cart>,
  paid: [Method, number][],
  overrides: Partial<Checkout> = {},
): Checkout {
  const cart: Cart = { ...EMPTY_CART, lines: [latte, onion], ...values };
  const { totalSatang } = calculateBill({
    lines: cart.lines,
    vatRateBp: 700,
    ...(cart.discount && { discount: cart.discount }),
  });
  const payments: Checkout['payments'][number][] = [];
  for (const [method, offeredSatang] of paid) {
    const payment = receivePayment({ totalSatang, payments, method, offeredSatang });
    if (payment) payments.push({ ...payment, paidAt: soldAt });
  }
  return {
    opId: testId(14, 1),
    orderId: testId(14, 2),
    documentId: testId(14, 3),
    soldAt,
    staffId: testId(12, 1),
    cart,
    payments,
    totalSatang,
    discountApprovedBy: null,
    ...overrides,
  };
}
const valid = (checkout: Checkout, facts: Context = context) => {
  const order = buildOrder(checkout, facts);
  expect(orderCreateSchema.parse(order)).toEqual(order);
  expect(verifyBill(order)).toEqual([]);
  return order;
};

describe('เนื้อหาของบิลที่ปิด', () => {
  it('มีตัวเลือก ของชั่งน้ำหนัก ส่วนลด และจ่ายหลายวิธี', () => {
    const order = valid(
      checkoutOf(
        {
          channel: 'dine_in',
          lines: [{ ...latte, discount: { type: 'amount', satang: 1000 } }, onion],
          discount: { type: 'percent', bp: 1000 },
        },
        [
          ['transfer', 5000],
          ['card', 2500],
          ['cash', 100_000],
        ],
        { discountApprovedBy: testId(12, 2) },
      ),
    );
    // (150 − 10 + 68.40) − 10%
    expect(order).toMatchObject({
      totalSatang: 18_756,
      vatRateBp: 700,
      channel: 'dine_in',
      queueNo: '12',
      businessDate: '2026-12-25',
      discountApprovedBy: testId(12, 2),
      document: {
        docNo: 5,
        taxProfileId: testId(8, 2),
        shopName: 'ร้านสมมติ',
        issuedAt: soldAt,
      },
    });
    expect(order.lines).toMatchObject([
      { modifiers: [{ name: 'ไข่มุก', priceSatang: 1000 }], trackStock: false },
      // แถวจากแอปรุ่นก่อนไม่มี trackStock และไม่มีตัวเลือก
      { modifiers: [], trackStock: true, qtyMilli: 855 },
    ]);
    expect(order.payments).toMatchObject([
      { method: 'transfer', amountSatang: 5000, tenderedSatang: null },
      { method: 'card', amountSatang: 2500, tenderedSatang: null },
      { method: 'cash', amountSatang: 11_256, tenderedSatang: 100_000 },
    ]);
  });

  it('บิล 0 บาทไม่มีการรับเงิน', () => {
    const order = valid(checkoutOf({ discount: { type: 'percent', bp: 10_000 } }, []));
    expect(order).toMatchObject({ totalSatang: 0, payments: [] });
  });

  it('ใช้ข้อมูลผู้เสียภาษีของวันที่ขาย ไม่ใช่แถวล่าสุด', () => {
    const before = checkoutOf({}, [['cash', 21_840]], { soldAt: '2026-09-30T16:59:59.000Z' });
    expect(valid(before)).toMatchObject({
      vatRateBp: null,
      document: { taxProfileId: testId(8, 1) },
    });
  });

  it('ร้านที่ไม่ใช้คิวไม่ส่งกลับบ้านหรือกินที่ร้าน', () => {
    const retail = { ...context, shop: { ...context.shop, businessType: 'retail' as const } };
    const order = valid(checkoutOf({ channel: 'dine_in' }, [['cash', 21_840]]), {
      ...retail,
      queueNo: null,
    });
    expect(order).toMatchObject({ channel: 'counter', queueNo: null });
  });
});

describe('หยุดก่อนบันทึก', () => {
  it.each([
    ['ไม่มีอัตรา VAT', { vatRates: [] }],
    ['ไม่มีข้อมูลผู้เสียภาษี', { taxProfiles: [] }],
  ])('%s', (_name, missing) => {
    const checkout = checkoutOf({}, [['cash', 21_840]]);
    expect(() => buildOrder(checkout, { ...context, ...missing })).toThrow('no_tax_info');
  });

  it.each([
    ['ยอดบนจอไม่ตรงกับบิล', checkoutOf({}, [['cash', 21_840]], { totalSatang: 21_839 })],
    ['ยังรับไม่ครบ', checkoutOf({}, [['cash', 21_839]])],
    ['ยังไม่ได้รับ', checkoutOf({}, [])],
  ])('%s', (_name, checkout) => {
    expect(() => buildOrder(checkout, context)).toThrow('amount_changed');
  });
});

it('บิลของโต๊ะเก็บชื่อโต๊ะ และเป็นการกินที่ร้านเสมอ', () => {
  const table = {
    ...{ ticketId: testId(19, 1), tableId: testId(18, 1), tableName: '5', mode: 'pay' as const },
    ...{ openedBy: testId(12, 1), openedAt: soldAt },
  };
  const checkout = checkoutOf({ channel: 'takeaway' }, [['cash', 100_000]], { table });
  const order = valid(checkout, { ...context, queueNo: null });
  expect(order).toMatchObject({
    channel: 'dine_in',
    queueNo: null,
    table: { id: testId(18, 1), name: '5' },
  });
  expect(valid(checkoutOf({}, [['cash', 100_000]]))).not.toHaveProperty('table');
});

describe('ค่าบริการ', () => {
  const table = {
    ...{ ticketId: testId(19, 1), tableId: testId(18, 1), tableName: 'โต๊ะ 5' },
    ...{ openedBy: testId(12, 1), openedAt: soldAt, mode: 'pay' as const, serviceChargeBp: 1000 },
  };
  const build = (values: Partial<Checkout>, lines = [latte]) =>
    buildOrder({ ...checkoutOf({ lines }, []), ...values }, { ...context, queueNo: null });
  const cash = (amountSatang: number) => ({
    totalSatang: amountSatang,
    payments: [
      { method: 'cash', amountSatang, tenderedSatang: amountSatang, paidAt: soldAt } as const,
    ],
  });

  it('คิดเฉพาะบิลของโต๊ะ และบิลที่ไม่คิดบอกอัตราที่ไม่ได้คิด', () => {
    const charged = build({ table, ...cash(16_500) });
    expect(charged).toMatchObject({ serviceChargeBp: 1000, serviceChargeSatang: 1500 });
    expect(charged).not.toHaveProperty('waivedServiceChargeBp');
    const waived = build({ table: { ...table, isServiceChargeWaived: true }, ...cash(15_000) });
    expect(waived).toMatchObject({ serviceChargeBp: 0, waivedServiceChargeBp: 1000 });
    expect(build(cash(15_000))).toMatchObject({ serviceChargeBp: 0, serviceChargeSatang: 0 });
    for (const order of [charged, waived]) {
      expect(orderCreateSchema.parse(order)).toEqual(order);
      expect(verifyBill(order)).toEqual([]);
    }
  });

  it('บิลที่มีสินค้ายกเว้น VAT ไม่คิดและไม่ถือว่าคนขายไม่คิด', () => {
    const order = build({ table, ...cash(15_000 + 6840) }, [latte, onion]);
    expect(order).toMatchObject({ serviceChargeBp: 0, serviceChargeSatang: 0 });
    expect(order).not.toHaveProperty('waivedServiceChargeBp');
  });

  it('ยอดบนจอไม่รวมค่าบริการที่บันทึกไว้ ต้องไม่ปิดบิล', () => {
    expect(() => build({ table, ...cash(15_000) })).toThrow('amount_changed');
  });
});
