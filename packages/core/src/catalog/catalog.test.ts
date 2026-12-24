import { describe, expect, it } from 'vitest';
import { barcodeSchema, createProductSchema, parsePrice, updateProductSchema } from './index.ts';

const id = '00000000-0000-4000-8000-000000000001';

describe('แปลงราคาที่พิมพ์เป็นสตางค์', () => {
  it.each([
    ['19.99', 1999],
    ['0.01', 1],
    ['0.29', 29],
    ['1.1', 110],
    ['65', 6500],
    ['65.', 6500],
    ['0', 0],
    [' 1,234.5 ', 123_450],
    ['1,000,000.00', 100_000_000],
  ])('%s', (text, satang) => {
    expect(parsePrice(text)).toBe(satang);
  });

  it('ตรงทุกค่าตั้งแต่ 0.00 ถึง 999.99', () => {
    for (let satang = 0; satang < 100_000; satang += 1) {
      const text = `${Math.floor(satang / 100)}.${String(satang % 100).padStart(2, '0')}`;
      if (parsePrice(text) !== satang) throw new Error(text);
    }
  });

  it.each([
    '',
    '.',
    '.5',
    '-1',
    '1.999',
    '1,5',
    '12,34',
    ',123',
    '1.234,50',
    '1e3',
    '1 000',
    '๑๐',
    'สิบ',
    '1000000.01',
    '9'.repeat(400),
  ])('ไม่รับ "%s"', (text) => {
    expect(parsePrice(text)).toBeNull();
  });
});

describe('รูปแบบสินค้า', () => {
  it('ใส่ชื่อและราคาอย่างเดียวได้ ที่เหลือใช้ค่าตั้งต้น', () => {
    expect(createProductSchema.parse({ id, name: ' ลาเต้ ', priceSatang: 6500 })).toEqual({
      id,
      name: 'ลาเต้',
      priceSatang: 6500,
      costSatang: null,
      categoryId: null,
      sku: null,
      sellBy: 'piece',
      unitName: 'ชิ้น',
      taxCategory: 'vat',
      trackStock: false,
      lowStockMilli: null,
      isAvailable: true,
      barcodes: [],
      modifierGroupIds: [],
    });
  });

  it.each([
    { name: '' },
    { name: '\u200b' },
    { name: 'ลาเต้\u202e' },
    { name: 'ก'.repeat(201) },
    { priceSatang: 19.99 },
    { priceSatang: -1 },
    { priceSatang: 100_000_001 },
    { barcodes: ['8850000000013', ' 8850000000013'] },
    { barcodes: ['0001', '0002', '0003', '0004', '0005', '0006'] },
    { id: 'x' },
    { shopId: id },
  ])('ไม่รับ %j', (wrong) => {
    const product = { id, name: 'ลาเต้', priceSatang: 6500, ...wrong };
    expect(createProductSchema.safeParse(product).success).toBe(false);
  });

  it('บาร์โค้ดรับตัวเลข ตัวอักษรอังกฤษ และเครื่องหมาย ยาว 4 ถึง 48 ตัว', () => {
    for (const code of ['8850', 'AB-12/3 X', 'a'.repeat(48)]) {
      expect(barcodeSchema.safeParse(code).success, code).toBe(true);
    }
    for (const code of ['123', 'a'.repeat(49), 'กขคง', '12\t34']) {
      expect(barcodeSchema.safeParse(code).success, code).toBe(false);
    }
  });

  it('การแก้ต้องมี rev และสิ่งที่แก้ ส่วนการเลิกขายทำพร้อมการแก้อื่นไม่ได้', () => {
    const accepts = (change: object) => updateProductSchema.safeParse(change).success;
    expect(accepts({ rev: 1, name: 'ใหม่' })).toBe(true);
    expect(accepts({ rev: 1, archived: true })).toBe(true);
    expect(accepts({ rev: 1 })).toBe(false);
    expect(accepts({ name: 'ใหม่' })).toBe(false);
    expect(accepts({ rev: 1, name: 'ใหม่', archived: true })).toBe(false);
    expect(accepts({ rev: 1, costSatang: null })).toBe(false);
  });
});
