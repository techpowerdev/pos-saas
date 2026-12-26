import type { PullResponse } from '@pos/core';
import type { CartLine, EnrolledDevice, IssuedDocument, NewOperation } from './sync/index.ts';

/** ข้อมูลสมมติสำหรับหน้าทดสอบ ห้ามใส่ข้อมูลของร้านจริง */

/** รหัสคงที่รูปแบบ UUIDv7 */
export const testId = (kind: number, n: number) =>
  `01900000-0000-7000-8${kind.toString(16).padStart(3, '0')}-${n.toString(16).padStart(12, '0')}`;

export const testDevice = (n = 1, shop = 1): EnrolledDevice => ({
  deviceId: testId(1, n),
  shopId: testId(2, shop),
  branchId: testId(3, shop),
  registerId: testId(4, shop),
});

export const emptyPull = (from: number, to: number, hasMore = false): PullResponse => ({
  shopId: testId(2, 1),
  deviceId: testId(1, 1),
  serverTime: '2026-12-24T00:00:00Z',
  from,
  to,
  hasMore,
  context: {
    vatRates: [{ effectiveFrom: '2026-01-01', rateBp: 700 }],
    docSeries: [{ id: testId(5, 1), docType: 'receipt', prefix: 'R01A' }],
    entitlement: null,
  },
  shops: [],
  taxProfiles: [],
  branches: [],
  registers: [],
  staff: [],
  categories: [],
  products: [],
  productBarcodes: [],
  modifierGroups: [],
  modifiers: [],
  productModifierGroups: [],
  diningTables: [],
});

export const testRegister = (code: string): PullResponse['registers'][number] => ({
  id: testId(4, 1),
  rev: 1,
  archivedAt: null,
  branchId: testId(3, 1),
  code,
  name: `จุดคิดเงิน ${code}`,
  taxMode: 'receipt_only',
  rdMachineCode: null,
  rdApprovedFrom: null,
  takesPayment: true,
});

export const testProduct = (n: number, rev = n): PullResponse['products'][number] => ({
  id: testId(6, n),
  rev,
  archivedAt: null,
  categoryId: testId(7, 1),
  name: `สินค้าสมมติ ${n}`,
  sku: `SKU-${n}`,
  priceSatang: 1000 + n,
  sellBy: 'piece',
  unitName: 'ชิ้น',
  taxCategory: 'vat',
  trackStock: true,
  lowStockMilli: null,
  isAvailable: true,
  imageKey: null,
  sortOrder: n,
});

/** แถวที่ร้านใหม่ทุกร้านมี ฐานข้อมูลบนเซิร์ฟเวอร์ให้ร้านที่เพิ่งสร้างมี `rev` เป็น 0 */
const newShop: Pick<PullResponse, 'shops' | 'taxProfiles'> = {
  shops: [
    {
      id: testId(2, 1),
      rev: 0,
      name: 'ร้านสมมติ',
      businessType: 'retail',
      modules: {},
      settings: {},
      timezone: 'Asia/Bangkok',
      dayCutover: '00:00:00',
    },
  ],
  taxProfiles: [
    {
      id: testId(8, 1),
      rev: 1,
      effectiveFrom: '2026-01-01',
      vatRegistered: false,
      legalName: null,
      taxId: null,
      address: null,
      createdAt: '2026-01-01T00:00:00Z',
    },
  ],
};

/** สินค้า `total` รายการ แบ่งเป็นชุดเหมือนที่เซิร์ฟเวอร์จะส่ง ต่อจากเลข `from` */
export function catalogPages(total: number, pageSize: number, from = 0): PullResponse[] {
  const pages: PullResponse[] = [];
  for (let start = 0; start < total; start += pageSize) {
    const count = Math.min(pageSize, total - start);
    const first = from + start;
    pages.push({
      ...emptyPull(first, first + count, start + count < total),
      ...(first === 0 && newShop),
      products: Array.from({ length: count }, (_, index) =>
        testProduct(start + index + 1, first + index + 1),
      ),
    });
  }
  return pages;
}

/** คำขอปิดบิลสมมติ สั่งซ้ำด้วยค่าเดิมได้ */
export function testBill(opId: string = crypto.randomUUID()) {
  const sale = testSale(opId);
  return {
    opId,
    docType: 'receipt' as const,
    build: ({ seriesId, docType, docNo }: IssuedDocument): [NewOperation] => [
      { ...sale, payload: { sale: sale.payload, document: { seriesId, docType, docNo } } },
    ],
  };
}

/** งานปิดบิลสมมติ เนื้อหาใกล้เคียงบิลสามรายการ */
export function testSale(opId: string, entityId: string = crypto.randomUUID()): NewOperation {
  const line = (n: number) => ({
    lineNo: n,
    productId: testId(6, n),
    name: `สินค้าสมมติ ${n}`,
    unitPriceSatang: 1000 + n,
    qtyMilli: 1000,
    netSatang: 1000 + n,
    taxCategory: 'vat',
  });
  return {
    opId,
    type: 'order.create',
    entityId,
    occurredAt: new Date().toISOString(),
    payload: {
      order: { totalSatang: 3006, vatRateBp: 700, vatSatang: 197, calcVersion: 1 },
      items: [line(1), line(2), line(3)],
      payments: [{ method: 'cash', amountSatang: 3006, tenderedSatang: 5000 }],
    },
  };
}

export const testCartLine = (n: number): CartLine => ({
  id: 1,
  productId: testId(6, n),
  name: `สินค้าทดสอบ ${n}`,
  sellBy: 'piece',
  unitName: 'ชิ้น',
  taxCategory: 'vat',
  unitPriceSatang: 1000,
  modifiersSatang: 0,
  qtyMilli: n * 1000,
});
