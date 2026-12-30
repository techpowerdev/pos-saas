import { z } from 'zod';

const id = z.uuid();
const rev = z.int().nonnegative();
const amount = z.int().nonnegative();
const date = z.iso.date();
const time = z.iso.datetime({ offset: true });
const nullableText = z.string().nullable();

/** ทุกแถวที่มีเลขลำดับการเปลี่ยนแปลง ถ้า `archivedAt` มีค่า เครื่องจะลบแถวนั้นออก */
const revised = { rev, archivedAt: time.nullable() };
const row = { id, ...revised };

const shop = z.object({
  id,
  rev,
  name: z.string(),
  businessType: z.enum(['retail', 'cafe', 'service', 'restaurant', 'other']),
  modules: z.record(z.string(), z.json()),
  settings: z.record(z.string(), z.json()),
  timezone: z.string(),
  dayCutover: z.string(),
});
const taxProfile = z.object({
  id,
  rev,
  effectiveFrom: date,
  vatRegistered: z.boolean(),
  legalName: nullableText,
  taxId: nullableText,
  address: nullableText,
  createdAt: time,
});
const branch = z.object({
  ...row,
  name: z.string(),
  taxBranchCode: z.string(),
  address: nullableText,
});
const register = z.object({
  ...row,
  branchId: id,
  code: z.string(),
  name: z.string(),
  taxMode: z.enum(['receipt_only', 'abbreviated', 'abbreviated_and_full']),
  rdMachineCode: nullableText,
  rdApprovedFrom: date.nullable(),
  /** เท็จคือรับออเดอร์อย่างเดียว */
  takesPayment: z.boolean().default(true),
});
const staff = z.object({
  ...row,
  name: z.string(),
  role: z.enum(['owner', 'cashier']),
  pinHash: z.string(),
});
const category = z.object({
  ...row,
  name: z.string(),
  color: nullableText,
  sortOrder: z.int(),
});
const product = z.object({
  ...row,
  categoryId: id.nullable(),
  name: z.string(),
  sku: nullableText,
  priceSatang: amount,
  sellBy: z.enum(['piece', 'weight']),
  unitName: z.string(),
  taxCategory: z.enum(['vat', 'exempt']),
  trackStock: z.boolean(),
  lowStockMilli: z.int().nullable(),
  isAvailable: z.boolean(),
  imageKey: nullableText,
  sortOrder: z.int(),
});
const productBarcode = z.object({ ...row, productId: id, barcode: z.string() });
const modifierGroup = z.object({
  ...row,
  name: z.string(),
  minSelect: z.int().nonnegative(),
  maxSelect: z.int().positive(),
  sortOrder: z.int(),
});
const modifier = z.object({
  ...row,
  groupId: id,
  name: z.string(),
  priceSatang: amount,
  isAvailable: z.boolean(),
  /** เซิร์ฟเวอร์รุ่นก่อนไม่ส่งช่องนี้ */
  isDefault: z.boolean().default(false),
  sortOrder: z.int(),
});
const productModifierGroup = z.object({
  ...revised,
  productId: id,
  groupId: id,
  sortOrder: z.int(),
});
const diningTable = z.object({
  ...row,
  branchId: id,
  zone: nullableText,
  name: z.string(),
  sortOrder: z.int(),
});

/** ข้อมูลที่ไม่มีเลขลำดับการเปลี่ยนแปลง จึงส่งทั้งชุดทุกครั้งและแทนที่ของเดิม */
const context = z.object({
  vatRates: z.array(z.object({ effectiveFrom: date, rateBp: z.int().min(0).max(3000) })),
  docSeries: z.array(
    z.object({
      id,
      docType: z.enum(['receipt', 'tax_abbreviated', 'tax_full', 'refund_slip', 'credit_note']),
      prefix: z.string(),
    }),
  ),
  entitlement: z
    .object({ plan: z.string(), paidUntil: date, graceDays: z.int().nonnegative() })
    .nullable(),
});

/**
 * ข้อมูลร้านหนึ่งชุดที่ส่งลงเครื่อง ครอบคลุมทุกแถวที่ `from < rev <= to`
 * การดึงครั้งแรก (`from = 0`) ต้องรวมแถวที่ `rev = 0` ด้วย เพราะร้านที่เพิ่งสร้างเริ่มที่ 0
 * ช่องที่ไม่อยู่ในรูปแบบนี้ เช่น ต้นทุนสินค้า จะถูกตัดทิ้งตอนตรวจ
 */
export const pullResponseSchema = z
  .object({
    shopId: id,
    /** เครื่องที่ขอ `docSeries` ต้องเป็นชุดเลขของเครื่องนี้เท่านั้น */
    deviceId: id,
    /** เวลาของฐานข้อมูลตอนอ่าน ใช้ตัดสินว่า `context` ชุดไหนใหม่กว่า */
    serverTime: time,
    from: rev,
    to: rev,
    hasMore: z.boolean(),
    /** งานของเครื่องนี้ที่ถูกกักและเจ้าของยังไม่ได้จัดการ เซิร์ฟเวอร์รุ่นเก่าไม่ส่ง */
    quarantined: z.int().nonnegative().optional(),
    /** การกู้ฐานข้อมูลครั้งล่าสุด เปลี่ยนแล้วเครื่องต้องดึงใหม่ตั้งแต่ต้น เซิร์ฟเวอร์รุ่นก่อน A11 ไม่ส่ง */
    restoreId: id.nullable().optional(),
    context,
    shops: z.array(shop),
    taxProfiles: z.array(taxProfile),
    branches: z.array(branch),
    registers: z.array(register),
    staff: z.array(staff),
    categories: z.array(category),
    products: z.array(product),
    productBarcodes: z.array(productBarcode),
    modifierGroups: z.array(modifierGroup),
    modifiers: z.array(modifier),
    productModifierGroups: z.array(productModifierGroup),
    /** เซิร์ฟเวอร์รุ่นก่อน R1 ไม่ส่ง */
    diningTables: z.array(diningTable).default([]),
  })
  .refine(({ from, to }) => to >= from, 'to ต้องไม่น้อยกว่า from')
  .refine(({ from, to, hasMore }) => !hasMore || to > from, 'ยังมีข้อมูลต่อ แต่ to ไม่ขยับ')
  .refine(({ shopId, shops }) => shops.every((item) => item.id === shopId), 'มีข้อมูลของร้านอื่น')
  .refine(
    ({ from, to, ...page }) =>
      Object.values(page)
        .filter((value) => Array.isArray(value))
        .flat()
        .every((item) => item.rev <= to && (item.rev > from || from === 0)),
    'มีแถวที่อยู่นอกช่วง',
  );

export type PullResponse = z.infer<typeof pullResponseSchema>;
