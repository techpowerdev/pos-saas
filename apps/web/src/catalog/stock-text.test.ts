import { expect, it } from 'vitest';
import { isLow, reasonName, signed } from './stock-text.ts';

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

it('จำนวนที่เปลี่ยนมีเครื่องหมายเสมอ และเหตุผลที่ไม่รู้จักไม่ทำให้พัง', () => {
  expect([12_000, -850, 1_200_500].map(signed)).toEqual(['+12', '−0.85', '+1,200.5']);
  expect([reasonName('waste'), reasonName('toString')]).toEqual(['ของเสีย', 'เรื่องอื่น']);
});
