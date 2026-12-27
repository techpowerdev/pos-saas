import type { Discount } from '@pos/core';
import { discountTotals } from '@pos/core';
import { describe, expect, it } from 'vitest';
import { type Cart, type CartLine, EMPTY_CART } from '../sync/index.ts';
import { removeLine, replaceLines, setLineDiscount, setQuantity } from './cart.ts';
import { calculateCart, discountText, needsApproval, type Seller } from './discount.ts';

const line = (id: number, baht: number, count: number, discount?: Discount): CartLine => ({
  id,
  productId: `สินค้า ${id}`,
  name: `สินค้า ${id}`,
  sellBy: 'piece',
  unitName: 'ชิ้น',
  taxCategory: 'vat',
  unitPriceSatang: baht * 100,
  modifiersSatang: 0,
  qtyMilli: count * 1000,
  ...(discount && { discount }),
});
const percent = (value: number): Discount => ({ type: 'percent', bp: value * 100 });
const baht = (value: number): Discount => ({ type: 'amount', satang: value * 100 });
const cartOf = (lines: CartLine[], discount: Discount | null = null): Cart => ({
  ...EMPTY_CART,
  lines,
  discount,
});
const cafe = (latte: Discount | undefined, discount: Discount | null) =>
  cartOf([line(1, 65, 2, latte), line(2, 30, 1)], discount);
const cashier: Seller = { id: 'cashier', role: 'cashier', discountCapBp: 1000 };
const isMissing = (cart: Cart, seller = cashier) =>
  needsApproval(cart, calculateCart(cart, 700), seller);
const approve = (cart: Cart): Cart => ({
  ...cart,
  approval: {
    ...discountTotals(calculateCart(cart, 700)),
    approvedBy: 'owner',
    approvedAt: '2026-12-25T03:00:00.000Z',
  },
});

it.each([
  ['1 ทั้งบิล 10%', cafe(undefined, percent(10)), 1600, 14_400, false],
  ['2 รายการ 10%', cafe(percent(10), null), 1300, 14_700, false],
  ['3 รายการ 20 บาท', cafe(baht(20), null), 2000, 14_000, true],
  ['4 ลดซ้อน', cafe(percent(10), percent(10)), 2770, 13_230, true],
  ['5 ทั้งบิล 20 บาท', cartOf([line(1, 100, 2)], baht(20)), 2000, 18_000, false],
  ['6 เอาออกหนึ่งชิ้น', cartOf([line(1, 100, 1)], baht(20)), 2000, 8000, true],
  ['7 เกินยอดบิล', cafe(undefined, baht(500)), 16_000, 0, true],
])('ตัวอย่างใน spec ข้อ %s', (_name, cart, discountSatang, totalSatang, isOver) => {
  const bill = calculateCart(cart, 700);
  expect(discountTotals(bill).discountSatang).toBe(discountSatang);
  expect(bill.totalSatang).toBe(totalSatang);
  expect(isMissing(cart)).toBe(isOver);
  expect(isMissing(cart, { ...cashier, role: 'owner' }), 'เจ้าของไม่ต้องขอ').toBe(false);
});

describe('การอนุมัติ', () => {
  const approved = approve(cafe(baht(20), percent(10)));

  it.each([
    ['ลดเท่าเพดานพอดี', cafe(undefined, percent(10)), false],
    ['ลดเกินเพดาน', cafe(baht(20), null), true],
    ['เจ้าของอนุมัติแล้ว', approved, false],
  ])('ใส่หรือล้างค่าบริการไม่เปลี่ยนว่าต้องขออนุมัติไหม: %s', (_name, cart, isAsked) => {
    for (const serviceChargeBp of [0, 1000]) {
      const bill = calculateCart(cart, 700, serviceChargeBp);
      expect(needsApproval(cart, bill, cashier)).toBe(isAsked);
    }
  });

  it('ใช้ได้กับบิลที่เจ้าของเห็น และไม่ขึ้นกับกลับบ้านหรือกินที่ร้าน', () => {
    expect(isMissing(approved)).toBe(false);
    expect(isMissing({ ...approved, channel: 'dine_in' })).toBe(false);
  });

  it.each([
    ['เพิ่มจำนวน', setQuantity(approved.lines, 2, 2000)],
    ['ลบรายการ', removeLine(approved.lines, 2)],
    ['แก้ส่วนลดรายการ', setLineDiscount(approved.lines, 1, baht(30))],
    ['สลับสินค้าโดยยอดเท่าเดิม', [...removeLine(approved.lines, 2), line(3, 30, 1)]],
  ])('%sแล้วใช้ไม่ได้', (_name, lines) => {
    expect(isMissing(replaceLines(approved, lines))).toBe(true);
  });

  it('แอปรุ่นก่อนแก้บิลโดยไม่ล้างการอนุมัติ ยอดไม่ตรงจึงใช้ไม่ได้', () => {
    expect(isMissing({ ...approved, lines: removeLine(approved.lines, 2) })).toBe(true);
  });

  it('เจ้าของลดเพดานกลางบิล ต้องขอ', () => {
    const cart = cafe(undefined, percent(10));
    expect(isMissing(cart)).toBe(false);
    expect(isMissing(cart, { ...cashier, discountCapBp: 500 })).toBe(true);
  });
});

it('ข้อความส่วนลด', () => {
  expect([percent(10), baht(1500)].map(discountText)).toEqual(['10%', '1,500 บาท']);
});
