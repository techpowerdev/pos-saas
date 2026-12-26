import { describe, expect, it } from 'vitest';
import { type PullResponse, pullResponseSchema } from './pull.ts';

const id = (n: number) => `01900000-0000-7000-8000-${n.toString().padStart(12, '0')}`;

const product = {
  id: id(2),
  rev: 5,
  archivedAt: null,
  categoryId: null,
  name: 'สินค้าสมมติ',
  sku: null,
  priceSatang: 5000,
  sellBy: 'piece' as const,
  unitName: 'ชิ้น',
  taxCategory: 'vat' as const,
  trackStock: true,
  lowStockMilli: null,
  isAvailable: true,
  imageKey: null,
  sortOrder: 0,
};

const response = (overrides: Partial<PullResponse> = {}): PullResponse => ({
  shopId: id(1),
  deviceId: id(3),
  serverTime: '2026-12-24T00:00:00Z',
  from: 0,
  to: 5,
  hasMore: false,
  context: { vatRates: [], docSeries: [], entitlement: null },
  shops: [],
  taxProfiles: [],
  branches: [],
  registers: [],
  staff: [],
  categories: [],
  products: [product],
  productBarcodes: [],
  modifierGroups: [],
  modifiers: [],
  productModifierGroups: [],
  diningTables: [],
  ...overrides,
});

describe('รูปแบบข้อมูลที่ส่งลงเครื่อง', () => {
  it('รับข้อมูลที่ถูกต้องและตัดต้นทุนทิ้ง', () => {
    const parsed = pullResponseSchema.parse({
      ...response(),
      products: [{ ...product, costSatang: 2000 }],
      productCosts: [{ productId: product.id, costSatang: 2000 }],
    });
    expect(parsed).toEqual(response());
  });

  it('เซิร์ฟเวอร์รุ่นก่อนไม่ส่งโต๊ะ ถือว่าไม่มีโต๊ะ', () => {
    const { diningTables, ...older } = response();
    expect(diningTables).toEqual([]);
    expect(pullResponseSchema.parse(older).diningTables).toEqual([]);
  });

  it('เซิร์ฟเวอร์รุ่นก่อนไม่ส่งค่าตั้งต้นของตัวเลือก ถือว่าไม่ใช่ค่าตั้งต้น', () => {
    const modifier = {
      id: id(4),
      rev: 5,
      archivedAt: null,
      groupId: id(5),
      name: 'แก้วใหญ่',
      priceSatang: 1000,
      isAvailable: true,
      sortOrder: 1,
    };
    const parsed = pullResponseSchema.parse({ ...response(), modifiers: [modifier] });
    expect(parsed.modifiers).toEqual([{ ...modifier, isDefault: false }]);
  });

  it('การดึงครั้งแรกรวมแถวที่ rev เป็น 0', () => {
    const page = response({ products: [{ ...product, rev: 0 }] });
    expect(pullResponseSchema.safeParse(page).success).toBe(true);
  });

  it.each([
    ['ราคามีทศนิยม', { products: [{ ...product, priceSatang: 50.5 }] }],
    ['ราคาติดลบ', { products: [{ ...product, priceSatang: -1 }] }],
    ['มีแถวใหม่กว่าช่วงที่บอก', { to: 4 }],
    ['มีแถวเก่ากว่าช่วงที่บอก', { from: 5, to: 6 }],
    ['ช่วงย้อนกลับ', { from: 6 }],
    ['ยังมีต่อแต่ไม่ขยับ', { from: 5, hasMore: true }],
  ])('ไม่รับเมื่อ%s', (_name, overrides) => {
    expect(pullResponseSchema.safeParse(response(overrides)).success).toBe(false);
  });
});
