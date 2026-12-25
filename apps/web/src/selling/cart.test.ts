import { calculateBill } from '@pos/core';
import { describe, expect, it } from 'vitest';
import type { CartLine } from '../sync/index.ts';
import {
  addToCart,
  EMPTY_CART,
  formatQuantity,
  modifierNames,
  piecesInCart,
  quantityByProduct,
  removeLine,
  replaceLines,
  setLineDiscount,
  setQuantity,
} from './cart.ts';
import type { Product } from './catalog.ts';

const product = (id: string, change: Partial<Product> = {}): Product => ({
  id,
  rev: 1,
  archivedAt: null,
  categoryId: null,
  name: `สินค้า ${id}`,
  sku: null,
  priceSatang: 1000,
  sellBy: 'piece',
  unitName: 'ชิ้น',
  taxCategory: 'vat',
  trackStock: false,
  lowStockMilli: null,
  isAvailable: true,
  imageKey: null,
  sortOrder: 0,
  ...change,
});
const water = product('water');
const soap = product('soap', { priceSatang: 1800 });
const banana = product('banana', { sellBy: 'weight', unitName: 'กก.', priceSatang: 3500 });

const add = (...items: [Product, number][]) =>
  items.reduce<CartLine[]>((lines, [item, qty]) => addToCart(lines, item, qty), []);
const quantities = (lines: CartLine[]) => lines.map((line) => [line.productId, line.qtyMilli]);

describe('ตะกร้า', () => {
  it('สินค้าเดิมเพิ่มจำนวนในแถวเดิม แม้มีสินค้าอื่นคั่น', () => {
    const lines = add([water, 1000], [soap, 1000], [water, 1000]);
    expect(quantities(lines)).toEqual([
      ['water', 2000],
      ['soap', 1000],
    ]);
  });

  it('สินค้าชั่งน้ำหนักแยกแถวทุกครั้ง', () => {
    const lines = add([banana, 850], [banana, 1200]);
    expect(quantities(lines)).toEqual([
      ['banana', 850],
      ['banana', 1200],
    ]);
    expect(new Set(lines.map((line) => line.id)).size).toBe(2);
  });

  it.each([
    ['ราคา', { priceSatang: 1200 }],
    ['ชื่อ', { name: 'ชื่อใหม่' }],
    ['หมวดภาษี', { taxCategory: 'exempt' }],
  ] as const)('ถ้า%sเปลี่ยนระหว่างทำบิล ของที่เพิ่มแยกแถวและของเดิมไม่เปลี่ยน', (_name, change) => {
    const before = add([water, 1000]);
    const after = addToCart(before, { ...water, ...change }, 1000);
    expect(after).toHaveLength(2);
    expect(after[0]).toEqual(before[0]);
  });

  it('แก้จำนวนและลบเฉพาะแถวนั้น โดยไม่แก้ตะกร้าเดิม', () => {
    const before = add([water, 1000], [soap, 1000]);
    const [first, second] = before;
    if (!first || !second) throw new Error('ต้องมีสองแถว');
    expect(quantities(setQuantity(before, second.id, 5000))).toEqual([
      ['water', 1000],
      ['soap', 5000],
    ]);
    expect(quantities(removeLine(before, first.id))).toEqual([['soap', 1000]]);
    expect(before).toEqual([first, second]);
  });

  it('รหัสแถวไม่ซ้ำหลังลบแล้วเพิ่มใหม่', () => {
    const lines = add([water, 1000], [soap, 1000], [banana, 500]);
    const next = addToCart(removeLine(lines, lines[0]?.id ?? 0), banana, 700);
    expect(new Set(next.map((line) => line.id)).size).toBe(3);
  });

  it('นับชิ้น โดยสินค้าชั่งน้ำหนักหนึ่งแถวเป็นหนึ่งรายการ', () => {
    const lines = add([water, 6000], [banana, 850], [banana, 300]);
    expect(piecesInCart(lines)).toBe(8);
    expect(Object.fromEntries(quantityByProduct(lines))).toEqual({ water: 6, banana: 2 });
  });

  it('ใช้คิดเงินด้วยสูตรกลางได้ทันที', () => {
    const bill = calculateBill({ lines: add([water, 2000], [banana, 850]), vatRateBp: 700 });
    expect(bill.lines.map((line) => line.netSatang)).toEqual([2000, 2975]);
  });

  it('น้ำหนักแสดงทศนิยม 3 ตำแหน่ง', () => {
    expect([850, 1000, 12_345].map(formatQuantity)).toEqual(['0.850', '1.000', '12.345']);
  });

  it('แถวที่ลดราคาไม่รวมกับชิ้นถัดไป แต่เพิ่มจำนวนในแถวแล้วยังลด', () => {
    const discount = { type: 'percent', bp: 1000 } as const;
    const [first] = add([water, 1000]);
    if (!first) throw new Error('ต้องมีหนึ่งแถว');
    let lines = setLineDiscount([first], first.id, discount);
    lines = addToCart(addToCart(lines, water, 1000), water, 1000);
    expect(lines.map((line) => [line.qtyMilli, line.discount])).toEqual([
      [1000, discount],
      [2000, undefined],
    ]);
    expect(setQuantity(lines, first.id, 2000)[0]?.discount).toEqual(discount);
    expect(setLineDiscount(lines, first.id, null)[0]).toEqual(first);
  });

  it('ลบจนบิลว่างคือบิลใหม่ ไม่มีส่วนลดหรือกินที่ร้านติดมา', () => {
    const lines = add([water, 1000]);
    const cart = {
      ...EMPTY_CART,
      lines,
      channel: 'dine_in',
      discount: { type: 'percent', bp: 1000 },
    } as const;
    expect(replaceLines(cart, lines)).toEqual(cart);
    expect(replaceLines(cart, [])).toEqual(EMPTY_CART);
  });

  describe('ตัวเลือก', () => {
    const latte = product('latte', { priceSatang: 6500 });
    const large = { id: 'large', name: 'ใหญ่', priceSatang: 1000 };
    const pearl = { id: 'pearl', name: 'ไข่มุก', priceSatang: 1000 };

    it('ลาเต้ 65 แก้วใหญ่ +10 ไข่มุก +10 สองแก้ว ได้ 170 บาท', () => {
      const lines = addToCart([], latte, 2000, [large, pearl]);
      expect(calculateBill({ lines, vatRateBp: 700 }).totalSatang).toBe(17_000);
      expect(lines.map(modifierNames)).toEqual(['ใหญ่, ไข่มุก']);
    });

    it('ตัวเลือกเหมือนกันรวมแถว ต่างกันแยกแถว', () => {
      let lines = addToCart([], latte, 1000, [large]);
      lines = addToCart(lines, latte, 1000);
      lines = addToCart(lines, latte, 1000, [large, pearl]);
      lines = addToCart(lines, latte, 2000, [large]);
      expect(lines.map((line) => [modifierNames(line), line.qtyMilli])).toEqual([
        ['ใหญ่', 3000],
        ['', 1000],
        ['ใหญ่, ไข่มุก', 1000],
      ]);
    });

    it.each([
      ['ราคา', { priceSatang: 1500 }],
      ['ชื่อ', { name: 'แก้วใหญ่' }],
    ])('แก้%sตัวเลือกแล้ว แถวเดิมไม่เปลี่ยน', (_name, change) => {
      const before = addToCart([], latte, 1000, [large]);
      const after = addToCart(before, latte, 1000, [{ ...large, ...change }]);
      expect(after).toHaveLength(2);
      expect(after[0]).toEqual(before[0]);
    });

    it('แถวจากแอปรุ่นก่อนที่ไม่มีช่องตัวเลือก รวมกับของที่ไม่มีตัวเลือก', () => {
      const [line] = add([water, 1000]);
      if (!line) throw new Error('ต้องมีหนึ่งแถว');
      const { modifiers: _modifiers, ...old } = line;
      expect(modifierNames(old)).toBe('');
      expect(quantities(addToCart([old], water, 1000))).toEqual([['water', 2000]]);
      expect(addToCart([old], water, 1000, [pearl])).toHaveLength(2);
    });
  });
});
