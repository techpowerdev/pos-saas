import type { PullResponse } from '@pos/core';
import { emptyPull, testDevice, testId, testProduct, testRegister } from './storage-test-data.ts';
import {
  applyPull,
  applyStock,
  type DeviceDatabase,
  enrollDevice,
  readPullProgress,
} from './sync/index.ts';
import { withTables } from './table-test-data.ts';

/** ร้านของชำและร้านกาแฟสมมติสำหรับลองหน้าขาย ห้ามใส่ข้อมูลของร้านจริง */

type Product = PullResponse['products'][number];
type Goods = { category: number; name: string; baht: number; barcode?: string } & Partial<
  Pick<Product, 'sellBy' | 'unitName' | 'taxCategory' | 'isAvailable' | 'sku'>
>;

const fresh = { sellBy: 'weight', unitName: 'กก.', taxCategory: 'exempt' } as const;
const goods: Goods[] = [
  { category: 1, name: 'น้ำดื่ม 600 มล.', baht: 7, barcode: '8850000000013' },
  { category: 1, name: 'โซดา', baht: 12, barcode: '012345678905' },
  { category: 1, name: 'ชาเขียวขวด', baht: 20, sku: 'TEA-01' },
  { category: 1, name: 'นมกล่องจืด', baht: 13.5 },
  { category: 1, name: 'น้ำส้มคั้น', baht: 25, isAvailable: false, barcode: '8850000000020' },
  { category: 2, name: 'มันฝรั่งทอด', baht: 20 },
  { category: 2, name: 'ปลาเส้น', baht: 10 },
  { category: 3, name: 'สบู่ก้อน', baht: 18 },
  { category: 3, name: 'ผงซักฟอกสูตรเข้มข้นกลิ่นดอกไม้ ถุงเติมขนาดใหญ่พิเศษ', baht: 1045 },
  { category: 3, name: 'ทิชชูม้วน', baht: 29 },
  { category: 4, name: 'ไข่ไก่ (ฟอง)', baht: 5, taxCategory: 'exempt' },
  { category: 4, name: 'กล้วยน้ำว้า', baht: 35, barcode: '8850000000037', ...fresh },
  { category: 4, name: 'หอมแดง', baht: 80, ...fresh },
  { category: 4, name: 'ผ้าตัดขาย', baht: 60, sellBy: 'weight', unitName: 'เมตร' },
];
const categories = ['เครื่องดื่ม', 'ขนม', 'ของใช้', 'ของสด'];

export const scenarios = ['vat', 'no-vat', 'no-rate', 'not-ready', 'no-series', 'cafe'] as const;
export type Scenario = (typeof scenarios)[number];

/** ชื่อ, บาท, แล้วตามด้วย `default` หรือ `sold-out` */
type Option = [string, number, ('default' | 'sold-out')?];
const cafeGroups: { name: string; min: number; max: number; options: Option[] }[] = [
  {
    name: 'ขนาด',
    min: 1,
    max: 1,
    options: [
      ['ปกติ', 0, 'default'],
      ['ใหญ่', 10],
    ],
  },
  {
    name: 'ความหวาน',
    min: 1,
    max: 1,
    options: [
      ['ไม่หวาน', 0],
      ['หวานน้อย', 0],
      ['หวานปกติ', 0, 'default'],
      ['หวานมาก', 0],
    ],
  },
  {
    name: 'เพิ่มเติม',
    min: 0,
    max: 20,
    options: [
      ['เพิ่มช็อตกาแฟ', 15],
      ['ไข่มุก', 10],
      ['นมโอ๊ต', 20, 'sold-out'],
    ],
  },
  {
    name: 'หลอด',
    min: 0,
    max: 1,
    options: [
      ['หลอดกระดาษ', 0],
      ['ไม่รับหลอด', 0],
    ],
  },
  {
    name: 'นม',
    min: 1,
    max: 1,
    options: [
      ['นมสด', 0, 'sold-out'],
      ['นมถั่วเหลือง', 5],
    ],
  },
  { name: 'ไส้', min: 1, max: 1, options: [['ครีม', 0, 'sold-out']] },
];
/** `groups` คือลำดับใน `cafeGroups` */
const cafeMenus: { name: string; baht: number; barcode?: string; groups: number[] }[] = [
  { name: 'ลาเต้เย็น', baht: 65, barcode: '8850000000044', groups: [0, 1, 2, 3] },
  { name: 'ชาไทยเย็น', baht: 50, groups: [0, 1] },
  { name: 'โกโก้เย็น', baht: 60, groups: [4] },
  { name: 'ขนมปังไส้ครีม', baht: 35, groups: [5] },
  { name: 'คุกกี้', baht: 25, groups: [] },
];

function cafeData(): Partial<PullResponse> {
  const row = { rev: 1, archivedAt: null };
  return {
    products: cafeMenus.map(({ name, baht }, index) => ({
      ...testProduct(index + 1, 1),
      name,
      priceSatang: baht * 100,
      unitName: 'แก้ว',
    })),
    productBarcodes: cafeMenus.flatMap(({ barcode }, index) =>
      barcode ? [{ ...row, id: testId(9, index), productId: testId(6, index + 1), barcode }] : [],
    ),
    modifierGroups: cafeGroups.map(({ name, min, max }, index) => ({
      ...row,
      id: testId(10, index),
      name,
      minSelect: min,
      maxSelect: max,
      sortOrder: 0,
    })),
    modifiers: cafeGroups.flatMap(({ options }, group) =>
      options.map(([name, baht, state], index) => ({
        ...row,
        id: testId(11, group * 100 + index),
        groupId: testId(10, group),
        name,
        priceSatang: baht * 100,
        isAvailable: state !== 'sold-out',
        // นมสดเป็นค่าตั้งต้นที่หมด
        isDefault: state === 'default' || name === 'นมสด' || name === 'ครีม',
        sortOrder: index,
      })),
    ),
    productModifierGroups: cafeMenus.flatMap(({ groups }, menu) =>
      groups.map((group, index) => ({
        ...row,
        productId: testId(6, menu + 1),
        groupId: testId(10, group),
        sortOrder: index,
      })),
    ),
  };
}

export function shopData(scenario: Scenario, deviceId: string, total: number): PullResponse {
  const row = { rev: 1, archivedAt: null };
  const page = emptyPull(0, 1, scenario === 'not-ready');
  const retail: PullResponse = {
    ...page,
    deviceId,
    context: {
      ...page.context,
      ...(scenario === 'no-rate' && { vatRates: [] }),
      docSeries:
        scenario === 'no-series'
          ? []
          : [
              ...page.context.docSeries,
              { id: testId(5, 2), docType: 'refund_slip', prefix: 'V01A' },
            ],
    },
    shops: [
      {
        id: page.shopId,
        rev: 1,
        name: 'ร้านของชำสมมติ',
        businessType: scenario === 'cafe' ? 'cafe' : 'retail',
        modules: {},
        settings:
          scenario === 'no-vat'
            ? {}
            : { promptpay: { id: '0000000000001', account_name: 'ร้านสมมติ ห้ามโอนจริง' } },
        timezone: 'Asia/Bangkok',
        dayCutover: '00:00:00',
      },
    ],
    taxProfiles: [
      {
        id: testId(8, 1),
        rev: 1,
        effectiveFrom: '2026-01-01',
        vatRegistered: scenario !== 'no-vat',
        ...(scenario === 'no-vat'
          ? { legalName: null, taxId: null, address: null }
          : {
              legalName: 'บริษัท ตัวอย่างสมมติ จำกัด',
              taxId: '0000000000001',
              address: '99/9 ถนนสมมติ แขวงตัวอย่าง เขตตัวอย่าง กรุงเทพมหานคร 10000',
            }),
        createdAt: '2026-01-01T00:00:00Z',
      },
    ],
    registers: [testRegister('01')],
    staff: [{ ...row, id: testId(12, 1), name: 'ฝน สมมติ', role: 'cashier', pinHash: '' }],
    categories: categories.map((name, index) => ({
      ...row,
      id: testId(7, index + 1),
      name,
      color: null,
      sortOrder: index,
    })),
    products: Array.from({ length: Math.max(total, goods.length) }, (_item, index) => {
      const product = testProduct(index + 1, 1);
      const item = goods[index];
      if (!item) return { ...product, categoryId: testId(7, (index % categories.length) + 1) };
      const { category, baht, barcode: _barcode, ...rest } = item;
      return {
        ...product,
        ...rest,
        categoryId: testId(7, category),
        priceSatang: Math.round(baht * 100),
      };
    }),
    productBarcodes: goods.flatMap(({ barcode }, index) =>
      barcode ? [{ ...row, id: testId(9, index), productId: testId(6, index + 1), barcode }] : [],
    ),
  };
  if (scenario !== 'cafe') return retail;
  const cafe = cafeData();
  const menus = cafe.products ?? [];
  return { ...retail, ...cafe, products: [...menus, ...retail.products.slice(menus.length)] };
}

/** ข้ามหน้าเปิดกะ ไม่มีงาน `shift.open` จึงไม่เปลี่ยนจำนวนที่รอส่ง */
export const skipOpenShift = (database: DeviceDatabase) =>
  database.writeState('shift', {
    id: testId(13, 1),
    openedBy: testId(12, 1),
    openedAt: '2026-12-24T01:00:00Z',
    openingFloatSatang: 100_000,
  });

/** แต่ละแบบใช้คนละเครื่อง ข้อมูลจึงไม่ปนกัน */
export async function openTestShop(
  scenario: Scenario,
  total: number,
  /** `hasLowStock` คือทุกสินค้าเหลือ 3 และใกล้หมด */
  { hasLowStock = false, hasShift = true, tableTotal = 0 } = {},
): Promise<DeviceDatabase> {
  const device = testDevice(100 + scenarios.indexOf(scenario) * 10_000 + total);
  const database = await enrollDevice(device);
  const { cursor } = await readPullProgress(database);
  if (cursor > 0) return database;
  const shop = shopData(scenario, device.deviceId, total);
  const data = tableTotal > 0 ? withTables(shop, tableTotal) : shop;
  if (hasLowStock) {
    for (const product of data.products) product.lowStockMilli = 5000;
  }
  await applyPull(database, data);
  if (hasShift) await skipOpenShift(database);
  if (hasLowStock) {
    const balances = data.products.map(({ id }) => ({ productId: id, onHandMilli: 3000 }));
    const { deviceId } = device;
    const time = new Date().toISOString();
    await applyStock(database, { deviceId, serverTime: time, lastSeq: 0, balances }, true);
  }
  return database;
}
