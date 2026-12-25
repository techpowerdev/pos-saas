import { describe, expect, it } from 'vitest';
import type { CartLine } from '../sync/index.ts';
import { heldAtText, heldItemsText, heldTotal } from './held-bill.ts';

const line = (values: Partial<CartLine>): CartLine => ({
  id: 1,
  productId: 'p1',
  name: 'ลาเต้',
  sellBy: 'piece',
  unitName: 'แก้ว',
  taxCategory: 'vat',
  unitPriceSatang: 6500,
  modifiersSatang: 0,
  qtyMilli: 2000,
  ...values,
});

describe('บิลที่พัก', () => {
  it('ยอดรวมตัวเลือกและส่วนลดทุกแบบ', () => {
    const lines = [
      line({ modifiersSatang: 1000, discount: { type: 'amount', satang: 1000 } }),
      line({ id: 2, taxCategory: 'exempt', unitPriceSatang: 1000, qtyMilli: 1000 }),
    ];
    expect(heldTotal({ lines, discount: null })).toBe(15_000);
    expect(heldTotal({ lines, discount: { type: 'percent', bp: 1000 } })).toBe(13_500);
  });

  it('บิลที่อ่านไม่ได้ไม่มียอด', () => {
    const lines = [line({ taxCategory: 'unknown' as CartLine['taxCategory'] })];
    expect(heldTotal({ lines, discount: null })).toBeNull();
    const discount = { type: 'points' } as never;
    expect(heldTotal({ lines: [line({})], discount })).toBeNull();
  });

  it('บอกสินค้าและจำนวน ของชั่งน้ำหนักบอกแค่ชื่อ', () => {
    const lines = [line({}), line({ name: 'กล้วย', sellBy: 'weight', qtyMilli: 850 })];
    expect(heldItemsText({ lines })).toBe('ลาเต้ ×2, กล้วย');
  });

  it('บอกวันที่เมื่อข้ามวันตามเวลาไทย', () => {
    const heldAt = '2026-12-24T16:30:00Z';
    expect(heldAtText(heldAt, Date.parse('2026-12-24T16:59:00Z'))).toBe('23:30 น.');
    expect(heldAtText(heldAt, Date.parse('2026-12-24T17:01:00Z'))).toBe('24 ธ.ค. 23:30 น.');
  });
});
