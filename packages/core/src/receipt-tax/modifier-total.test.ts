import { expect, it } from 'vitest';
import { calculateBill, sumModifiers } from './index.ts';

it('รวมราคาตัวเลือกต่อแก้ว แล้วสูตรกลางคูณตามจำนวน', () => {
  const modifiers = [{ priceSatang: 1000 }, { priceSatang: 0 }, { priceSatang: 1000 }];
  const latte = { unitPriceSatang: 6500, qtyMilli: 2000, taxCategory: 'vat' } as const;
  const line = { ...latte, modifiersSatang: sumModifiers(modifiers) };
  expect(calculateBill({ lines: [line], vatRateBp: 700 }).totalSatang).toBe(17_000);
  expect(sumModifiers([])).toBe(0);
});
