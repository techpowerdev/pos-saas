import { describe, expect, it } from 'vitest';
import { fromJsonNames, toJsonNames } from './json-names.ts';

const inCode = {
  shopId: 's1',
  priceSatang: 5000,
  staff: [{ pinHash: 'x', archivedAt: null }],
  vat: { registered: true, taxId: '1' },
};
const inJson = {
  shop_id: 's1',
  price_satang: 5000,
  staff: [{ pin_hash: 'x', archived_at: null }],
  vat: { registered: true, tax_id: '1' },
};

describe('ชื่อช่องใน JSON', () => {
  it('ส่งเป็น snake_case และรับกลับเป็นชื่อในโค้ด รวมช่องที่ซ้อนกัน', () => {
    expect(toJsonNames(inCode)).toEqual(inJson);
    expect(fromJsonNames(inJson)).toEqual(inCode);
  });

  it('ไม่แก้ค่า และไม่แก้ชื่อในช่องที่เป็นข้อมูล', () => {
    const at = new Date(0);
    const value = {
      name: 'shopId',
      at,
      settings: { fooBar: 1, foo_bar: 2 },
      modules: { aB: true },
    };
    expect(toJsonNames(value)).toEqual(value);
    expect(fromJsonNames(value)).toEqual(value);
    expect([null, undefined, 1, 'a_b'].map(toJsonNames)).toEqual([null, undefined, 1, 'a_b']);
  });

  it('ไม่รับ JSON ที่ซ้อนกันลึกเกินไป', () => {
    const nested = (depth: number) => JSON.parse('['.repeat(depth) + ']'.repeat(depth));
    expect(fromJsonNames(nested(64))).toEqual(nested(64));
    expect(() => fromJsonNames(nested(65))).toThrow(RangeError);
  });

  it('ไม่รับ camelCase แทน snake_case', () => {
    expect(fromJsonNames({ shopId: 's1' })).not.toHaveProperty('shopId');
  });
});
