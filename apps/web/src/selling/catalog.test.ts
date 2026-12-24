import { describe, expect, it } from 'vitest';
import { buildCatalog, type CatalogRows, findByBarcode, listProducts } from './catalog.ts';

const base = { rev: 1, archivedAt: null };
const product = (
  id: string,
  name: string,
  categoryId: string | null,
  sortOrder = 0,
  sku: string | null = null,
): CatalogRows['products'][number] => ({
  ...base,
  id,
  name,
  categoryId,
  sku,
  sortOrder,
  priceSatang: 1000,
  sellBy: 'piece',
  unitName: 'ชิ้น',
  taxCategory: 'vat',
  trackStock: false,
  lowStockMilli: null,
  isAvailable: true,
  imageKey: null,
});
const barcode = (productId: string, code: string) => ({
  ...base,
  id: code,
  productId,
  barcode: code,
});

const noModifiers = { modifierGroups: [], modifiers: [], productModifierGroups: [] };

const catalog = buildCatalog({
  ...noModifiers,
  categories: [
    { ...base, id: 'snack', name: 'ขนม', color: null, sortOrder: 2 },
    { ...base, id: 'drink', name: 'เครื่องดื่ม', color: null, sortOrder: 1 },
  ],
  products: [
    product('loose', 'ถุงผ้า', null),
    product('chips', 'มันฝรั่งทอด Classic', 'snack'),
    product('tea', 'ชาเขียวขวด', 'drink', 2, 'TEA-01'),
    product('water', 'น้ำดื่ม 600 มล.', 'drink', 1),
  ],
  productBarcodes: [
    barcode('water', '8850000000013'),
    barcode('tea', '012345678905'),
    barcode('chips', 'AB-12'),
    barcode('gone', '8850000000099'),
  ],
});
const names = (categoryId: string | null, query = '') =>
  listProducts(catalog, categoryId, query).map(({ id }) => id);

describe('รายการสินค้า', () => {
  it('เรียงตามหมวด ลำดับ แล้วชื่อ สินค้าไม่มีหมวดอยู่ท้าย', () => {
    expect(catalog.categories.map(({ id }) => id)).toEqual(['drink', 'snack']);
    expect(names(null)).toEqual(['water', 'tea', 'chips', 'loose']);
    expect(names('drink')).toEqual(['water', 'tea']);
  });

  it.each([
    ['บางส่วนของชื่อ', 'ดื่ม', ['water']],
    ['ไม่สนช่องว่าง', ' น้ำดื่ม600 ', ['water']],
    ['ไม่สนตัวพิมพ์', 'classic', ['chips']],
    ['รหัสสินค้า', 'tea-0', ['tea']],
    ['บาร์โค้ด', '885000', ['water']],
    ['บาร์โค้ดอีกรูปแบบ', '0012345678905', ['tea']],
    ['ไม่มี', 'กาแฟ', []],
  ])('ค้นหาด้วย%s', (_name, query, expected) => {
    expect(names(null, query)).toEqual(expected);
  });

  it('ค้นหาทุกหมวด แม้เลือกหมวดอยู่', () => {
    expect(names('drink', 'มันฝรั่ง')).toEqual(['chips']);
  });
});

describe('หาจากบาร์โค้ด', () => {
  const find = (code: string) => findByBarcode(catalog, code)?.id;

  it('ต้องตรงทั้งรหัส', () => {
    expect(find('8850000000013')).toBe('water');
    expect(find('AB-12')).toBe('chips');
    expect(find('885000000001')).toBeUndefined();
  });

  it('ร้านมีสินค้าสองตัวที่ใช้เลขเดียวกันคนละรูปแบบ ได้ตัวที่ตรงทุกหลัก', () => {
    const both = buildCatalog({
      ...noModifiers,
      categories: [],
      products: [product('upc', 'ก', null), product('ean', 'ข', null)],
      productBarcodes: [barcode('upc', '012345678905'), barcode('ean', '0012345678905')],
    });
    expect(findByBarcode(both, '012345678905')?.id).toBe('upc');
    expect(findByBarcode(both, '0012345678905')?.id).toBe('ean');
  });

  it('UPC 12 หลักกับ EAN 13 หลักที่ขึ้นต้นด้วย 0 เป็นเลขเดียวกัน', () => {
    expect(find('012345678905')).toBe('tea');
    expect(find('0012345678905')).toBe('tea');
  });

  it('บาร์โค้ดของสินค้าที่เลิกขายแล้ว ถือว่าไม่พบ', () => {
    expect(find('8850000000099')).toBeUndefined();
  });
});

describe('กลุ่มตัวเลือกของสินค้า', () => {
  const group = (id: string, sortOrder = 0) => ({
    ...base,
    id,
    name: id,
    minSelect: 0,
    maxSelect: 1,
    sortOrder,
  });
  const modifier = (id: string, groupId: string, sortOrder: number) => ({
    ...base,
    id,
    groupId,
    name: id,
    priceSatang: 0,
    isAvailable: true,
    isDefault: false,
    sortOrder,
  });
  const link = (productId: string, groupId: string, sortOrder: number) => ({
    ...base,
    productId,
    groupId,
    sortOrder,
  });

  it('เรียงกลุ่มตามที่ผูกกับสินค้า และข้ามกลุ่มที่ไม่มีหรือว่าง', () => {
    const { modifierGroups } = buildCatalog({
      categories: [],
      products: [product('latte', 'ลาเต้', null), product('tea', 'ชา', null)],
      productBarcodes: [],
      modifierGroups: [group('size', 1), group('sweet', 0), group('empty')],
      modifiers: [
        modifier('large', 'size', 1),
        modifier('small', 'size', 0),
        modifier('less', 'sweet', 0),
        modifier('lost', 'gone', 0),
      ],
      productModifierGroups: [
        link('latte', 'sweet', 1),
        link('latte', 'size', 0),
        link('latte', 'empty', 2),
        link('latte', 'gone', 3),
        link('tea', 'empty', 0),
      ],
    });
    const shown = modifierGroups
      .get('latte')
      ?.map(({ id, modifiers }) => [id, modifiers.map((item) => item.id)]);
    expect(shown).toEqual([
      ['size', ['small', 'large']],
      ['sweet', ['less']],
    ]);
    expect(modifierGroups.has('tea')).toBe(false);
  });
});
