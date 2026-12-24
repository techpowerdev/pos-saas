import { expect, it } from 'vitest';
import {
  createStockMovementSchema,
  isLow,
  MAX_STOCK_MILLI,
  parseQuantity,
  STOCK_KINDS,
  stockDelta,
  stockMoveSchema,
} from './stock.ts';

const id = '01900000-0000-7000-8000-000000000001';
const move = { kind: 'receive', productId: id, qtyMilli: 1000, staffId: id, approvedBy: null };

it('รับเข้าเป็นบวก ของเสียและใช้เองเป็นลบ ส่วนนับใหม่ไม่ใช่การบวกลบ', () => {
  const deltas = STOCK_KINDS.map((kind) => stockDelta({ kind, qtyMilli: 2500 }));
  expect(deltas).toEqual([2500, -2500, -2500, null]);
});

it('จำนวนต้องมากกว่า 0 เว้นแต่นับได้ 0 และไม่เกินเพดาน', () => {
  const accepts = (change: object) => stockMoveSchema.safeParse({ ...move, ...change }).success;
  for (const kind of STOCK_KINDS) {
    expect(accepts({ kind, qtyMilli: 0 }), kind).toBe(kind === 'count');
    expect(accepts({ kind, qtyMilli: MAX_STOCK_MILLI }), kind).toBe(true);
    expect(accepts({ kind, qtyMilli: MAX_STOCK_MILLI + 1 }), kind).toBe(false);
    expect(accepts({ kind, qtyMilli: -1 }), kind).toBe(false);
    expect(accepts({ kind, qtyMilli: 0.5 }), kind).toBe(false);
  }
});

it('ไม่รับช่องที่ไม่รู้จัก เช่น ร้าน ต้นทุน หรือคนทำที่อ้างเองจากมือถือ', () => {
  for (const extra of [{ shopId: id }, { unitCostSatang: 1 }, { deltaMilli: 5 }]) {
    expect(stockMoveSchema.safeParse({ ...move, ...extra }).success).toBe(false);
  }
  const { staffId, approvedBy: _approvedBy, ...values } = move;
  expect(createStockMovementSchema.safeParse({ id, ...values }).success).toBe(true);
  expect(createStockMovementSchema.safeParse({ id, ...values, staffId }).success).toBe(false);
});

it.each([
  ['12', 12_000, 12_000],
  [' 1,200 ', 1_200_000, 1_200_000],
  ['0', 0, 0],
  ['2.', 2000, 2000],
  ['0.85', null, 850],
  ['1.005', null, 1005],
  ['1.0005', null, null],
  ['1000000', MAX_STOCK_MILLI, MAX_STOCK_MILLI],
  ['1000001', null, null],
  ['', null, null],
  ['-1', null, null],
  ['1e3', null, null],
])('อ่านจำนวน "%s"', (text, piece, weight) => {
  expect(parseQuantity(text, 'piece')).toBe(piece);
  expect(parseQuantity(text, 'weight')).toBe(weight);
});

it('ใกล้หมดเมื่อเหลือไม่เกินที่ตั้ง ไม่ตั้ง ไม่รู้ยอด หรือไม่ตัดสต๊อกคือไม่เตือน', () => {
  const product = { trackStock: true, lowStockMilli: 5000 };
  expect([5001, 5000, 0, -1000].map((onHand) => isLow(product, onHand))).toEqual([
    false,
    true,
    true,
    true,
  ]);
  expect(isLow(product, null)).toBe(false);
  expect(isLow({ ...product, lowStockMilli: null }, 0)).toBe(false);
  expect(isLow({ ...product, trackStock: false }, 0)).toBe(false);
  expect(isLow({ ...product, lowStockMilli: 0 }, 0)).toBe(true);
});
