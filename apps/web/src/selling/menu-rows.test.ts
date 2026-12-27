import { describe, expect, it } from 'vitest';
import type { CartLine } from '../sync/index.ts';
import { roundByProduct } from './menu-rows.tsx';

const line = (id: number, productId: string, more: object = {}): CartLine => ({
  ...{ id, productId, name: productId, sellBy: 'piece', unitName: 'ชิ้น', taxCategory: 'vat' },
  ...{ unitPriceSatang: 1000, modifiers: [], modifiersSatang: 0, trackStock: false },
  qtyMilli: 1000,
  ...more,
});
const spicy = { id: 'm1', name: 'เผ็ด', priceSatang: 0 };

describe('สรุปรอบตามเมนู', () => {
  it('เมนูที่มีแถวเดียวลดได้ทันทีและบอกตัวเลือก', () => {
    const round = roundByProduct([line(4, 'ต้มยำ', { qtyMilli: 2000, modifiers: [spicy] })]);
    expect(round.get('ต้มยำ')).toEqual({ quantity: 2, lineId: 4, options: 'เผ็ด' });
  });

  it('เมนูที่มีหลายแถวหรือเป็นของชั่งต้องเลือกแถวเอง', () => {
    const round = roundByProduct([
      line(1, 'ต้มยำ', { modifiers: [spicy] }),
      line(2, 'ต้มยำ'),
      line(3, 'ต้มยำ', { modifiers: [{ ...spicy, id: 'm2', name: 'ไม่เผ็ด' }] }),
      line(4, 'ปลา', { sellBy: 'weight', qtyMilli: 450 }),
    ]);
    expect(round.get('ต้มยำ')).toEqual({ quantity: 3, lineId: null, options: 'หลายแบบ' });
    expect(round.get('ปลา')?.lineId).toBeNull();
  });
});
