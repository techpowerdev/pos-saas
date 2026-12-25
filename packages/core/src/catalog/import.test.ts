import { describe, expect, it } from 'vitest';
import {
  createProductMatcher,
  parsePrice,
  parseQuantity,
  productImportSchema,
  typedNumber,
} from './index.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('ตัวเลขจากไฟล์', () => {
  it.each([
    [19.989999999999998, 1999],
    [0.1 + 0.2, 30],
    [65, 6500],
    [0, 0],
    [999_999.99, 99_999_999],
    [19.999, null],
    [0.005, null],
    [-5, null],
    [1e21, null],
  ])('ราคา %s', (value, satang) => {
    expect(parsePrice(typedNumber(value, 2))).toBe(satang);
  });

  it('ตรงทุกสตางค์แม้คูณและหารมาก่อน', () => {
    for (let satang = 0; satang < 200_000; satang += 1) {
      const value = ((satang / 100) * 1.1) / 1.1;
      if (parsePrice(typedNumber(value, 2)) !== satang) throw new Error(String(value));
    }
  });

  it('จำนวนมีทศนิยมได้ 3 ตำแหน่งเฉพาะที่ขายตามน้ำหนัก', () => {
    expect(parseQuantity(typedNumber(35.5, 3), 'weight')).toBe(35_500);
    expect(parseQuantity(typedNumber(35.5, 3), 'piece')).toBeNull();
    expect(parseQuantity(typedNumber(24, 3), 'piece')).toBe(24_000);
    expect(parseQuantity(typedNumber(-1, 3), 'piece')).toBeNull();
  });
});

describe('สินค้าตัวเดียวกัน', () => {
  const shop = [
    { name: 'น้ำปลา', sku: null, barcodes: ['012345678905'] },
    { name: 'Latte', sku: 'CF-1', barcodes: [] },
    { name: 'ชาไทย', sku: null, barcodes: [] },
  ];
  const matcher = createProductMatcher<(typeof shop)[number]>();
  for (const product of shop) matcher.add(product);
  const find = (name: string, sku: string | null = null, ...barcodes: string[]) =>
    matcher.find({ name, sku, barcodes })?.product.name;

  it('บาร์โค้ดหรือรหัสตรงกัน แม้ชื่อต่างและเป็น UPC คนละรูปแบบ', () => {
    expect(find('ชื่ออื่น', null, '0012345678905')).toBe('น้ำปลา');
    expect(find('ชื่ออื่น', 'CF-1', '9999')).toBe('Latte');
    expect(find('ชื่ออื่น', '012345678905')).toBeUndefined();
  });

  it('บอกว่าซ้ำเพราะอะไร', () => {
    const by = (sku: string | null, barcodes: string[]) =>
      matcher.find({ name: 'ชาไทย', sku, barcodes })?.by;
    expect([by('CF-1', ['012345678905']), by('CF-1', []), by(null, [])]).toEqual([
      'barcode',
      'sku',
      'name',
    ]);
  });

  it('ดูชื่อเมื่อฝั่งใดฝั่งหนึ่งไม่มีเลข', () => {
    expect(find('  latte ')).toBe('Latte');
    expect(find('ชาไทย', null, '9999')).toBe('ชาไทย');
    expect(find('น้ำปลา', null, '9999')).toBeUndefined();
  });
});

describe('คำขอนำเข้า', () => {
  const product = { id: id(1), name: 'ก', priceSatang: 100 };
  const accepts = (...products: object[]) =>
    productImportSchema.safeParse({ id: id(9), categories: [], products }).success;

  it('ใส่แค่ชื่อกับราคาได้ และยอดตั้งต้นต้องคู่กับการตัดสต๊อก', () => {
    expect(accepts(product)).toBe(true);
    expect(accepts({ ...product, openingMilli: 0, trackStock: true })).toBe(true);
    expect(accepts({ ...product, openingMilli: 1000 })).toBe(false);
    expect(accepts({ ...product, openingMilli: 1500, trackStock: true })).toBe(false);
    expect(accepts({ ...product, openingMilli: 1500, trackStock: true, sellBy: 'weight' })).toBe(
      true,
    );
    expect(accepts()).toBe(false);
  });

  it('ไม่รับรหัส รหัสสินค้า หรือบาร์โค้ดที่ซ้ำกันในชุด', () => {
    const other = { ...product, id: id(2) };
    expect(accepts(product, other)).toBe(true);
    expect(accepts(product, product)).toBe(false);
    const codes = (from: number) => Array.from({ length: 5 }, (_, n) => String(10_000 + from + n));
    const many = (count: number) =>
      Array.from({ length: count }, (_, n) => ({ ...product, id: id(n), barcodes: codes(n * 5) }));
    expect([accepts(...many(2000)), accepts(...many(2001))]).toEqual([true, false]);
    expect(accepts({ ...product, sku: 'A' }, { ...other, sku: 'A' })).toBe(false);
    expect(
      accepts(
        { ...product, barcodes: ['012345678905'] },
        { ...other, barcodes: ['0012345678905'] },
      ),
    ).toBe(false);
  });
});
