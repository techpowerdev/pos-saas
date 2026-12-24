import { describe, expect, it } from 'vitest';
import {
  createModifierGroupSchema,
  createProductSchema,
  MAX_MODIFIERS,
  MAX_PRODUCT_MODIFIER_GROUPS,
  modifierGroupValuesSchema,
  updateModifierGroupSchema,
  updateProductSchema,
} from './index.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const modifier = (n: number, change: object = {}) => ({
  id: id(n),
  name: `ตัวเลือก ${n}`,
  priceSatang: 0,
  isDefault: false,
  isAvailable: true,
  ...change,
});
const size = {
  name: 'ขนาด',
  minSelect: 1,
  maxSelect: 1,
  modifiers: [modifier(1, { isDefault: true }), modifier(2, { priceSatang: 1000 })],
};
const messageOf = (value: unknown) => modifierGroupValuesSchema.safeParse(value).error?.issues[0];

describe('กลุ่มตัวเลือก', () => {
  it('รับทั้งกลุ่มที่ต้องเลือก และกลุ่มที่เลือกได้หลายอย่าง', () => {
    expect(modifierGroupValuesSchema.parse(size)).toEqual(size);
    const topping = { ...size, minSelect: 0, maxSelect: 20, modifiers: [modifier(1)] };
    expect(createModifierGroupSchema.parse({ id: id(9), ...topping }).maxSelect).toBe(20);
  });

  it.each([
    ['ต้องเลือกแต่ไม่มีค่าตั้งต้น', { modifiers: [modifier(1)] }],
    ['ค่าตั้งต้นสองตัว', { modifiers: [1, 2].map((n) => modifier(n, { isDefault: true })) }],
    ['ไม่บังคับแต่มีค่าตั้งต้น', { minSelect: 0 }],
    ['ไม่มีตัวเลือก', { minSelect: 0, modifiers: [] }],
    ['ชื่อซ้ำ', { minSelect: 0, modifiers: [1, 2].map((n) => modifier(n, { name: 'ใหญ่' })) }],
    [
      'ชื่อต่างกันแค่เว้นวรรค',
      { minSelect: 0, modifiers: ['แก้ว ใหญ่', 'แก้ว  ใหญ่'].map((name, n) => modifier(n, { name })) },
    ],
    ['รหัสซ้ำ', { minSelect: 0, modifiers: [modifier(1), modifier(1, { name: 'อื่น' })] }],
    ['ราคาติดลบ', { modifiers: [modifier(1, { isDefault: true, priceSatang: -1 })] }],
    ['บังคับเลือกมากกว่าหนึ่ง', { minSelect: 2, maxSelect: 2 }],
    ['เลือกได้ศูนย์อย่าง', { maxSelect: 0 }],
    ['ชื่อว่าง', { name: ' ' }],
  ])('ไม่รับ: %s', (_, change) => {
    expect(messageOf({ ...size, ...change })).toBeDefined();
  });

  it('แก้ต้องส่งทั้งกลุ่ม หรือเลิกใช้อย่างเดียว', () => {
    expect(updateModifierGroupSchema.safeParse({ rev: 1, ...size }).success).toBe(true);
    expect(updateModifierGroupSchema.safeParse({ rev: 1, archived: true }).success).toBe(false);
    const archive = { rev: 1, archived: true, affectedProducts: 2 };
    expect(updateModifierGroupSchema.safeParse(archive).success).toBe(true);
    expect(updateModifierGroupSchema.safeParse({ rev: 1, name: 'ขนาด' }).success).toBe(false);
  });
});

describe('กลุ่มที่สินค้าใช้', () => {
  const product = { id: id(1), name: 'ลาเต้', priceSatang: 6500 };

  it('ไม่ส่งมาคือไม่มีกลุ่ม และไม่ซ้ำหรือเกินเพดาน', () => {
    expect(createProductSchema.parse(product).modifierGroupIds).toEqual([]);
    const withIds = (ids: string[]) =>
      createProductSchema.safeParse({ ...product, modifierGroupIds: ids }).success;
    expect(withIds([id(2), id(3)])).toBe(true);
    expect(withIds([id(2), id(2)])).toBe(false);
    const many = Array.from({ length: MAX_PRODUCT_MODIFIER_GROUPS + 1 }, (_, n) => id(n + 2));
    expect(withIds(many)).toBe(false);
  });

  it('แก้ช่องอื่นไม่แตะกลุ่ม', () => {
    expect(updateProductSchema.parse({ rev: 1, name: 'ก' })).toEqual({ rev: 1, name: 'ก' });
  });

  it('เลือกครบทุกตัวแล้วยังไม่เกินที่เซิร์ฟเวอร์รับในหนึ่งรายการ', () => {
    expect(MAX_MODIFIERS * MAX_PRODUCT_MODIFIER_GROUPS).toBeLessThanOrEqual(100);
  });
});
