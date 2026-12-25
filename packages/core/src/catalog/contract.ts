import { z } from 'zod';
import { textLine } from '../platform/index.ts';
import { modifierGroupIdsSchema, modifierGroupSchema } from './modifiers.ts';
import { MAX_PRICE_SATANG } from './price.ts';
import { MAX_STOCK_MILLI, onHandSchema } from './stock.ts';

/** เครื่องขายรับเฉพาะ UUID ที่ถูกรูปแบบ รหัสที่แอปสร้างจึงต้องตรวจแบบเดียวกัน */
const id = z.uuid();
const rev = z.int().nonnegative();
const amount = z.int().min(0).max(MAX_PRICE_SATANG);

export const MAX_BARCODES = 5;
/** กันคำขอที่ผิดปกติ และให้เครื่องขายดึงข้อมูลได้ในเวลาที่กำหนด */
export const MAX_PRODUCTS = 5000;
export const MAX_CATEGORIES = 100;

/** ตัวอักษรที่เครื่องสแกนส่งได้ ความยาวขั้นต่ำเท่ากับที่หน้าขายยอมรับ */
export const barcodeSchema = z
  .string()
  .trim()
  .min(4, 'บาร์โค้ดสั้นเกินไป ต้องมีอย่างน้อย 4 ตัว')
  .max(48, 'บาร์โค้ดยาวเกินไป')
  .regex(/^[ -~]*$/, 'บาร์โค้ดใช้ได้เฉพาะตัวเลข ตัวอักษรอังกฤษ และเครื่องหมาย');

const productFields = z.object({
  name: textLine(200, 'กรุณาใส่ชื่อสินค้า', 'ชื่อสินค้ายาวเกินไป'),
  categoryId: id.nullable(),
  sku: textLine(60, 'กรุณาใส่รหัสสินค้า', 'รหัสสินค้ายาวเกินไป').nullable(),
  priceSatang: amount,
  sellBy: z.enum(['piece', 'weight']),
  unitName: textLine(20, 'กรุณาใส่หน่วย', 'หน่วยยาวเกินไป'),
  taxCategory: z.enum(['vat', 'exempt']),
  trackStock: z.boolean(),
  /** เตือนว่าใกล้หมดเมื่อเหลือไม่เกินเท่านี้ `null` คือไม่เตือน */
  lowStockMilli: z.int().min(0).max(MAX_STOCK_MILLI).nullable(),
  isAvailable: z.boolean(),
  barcodes: z
    .array(barcodeSchema)
    .max(MAX_BARCODES, `ใส่บาร์โค้ดได้ไม่เกิน ${MAX_BARCODES} เลข`)
    .refine((codes) => new Set(codes).size === codes.length, 'ใส่บาร์โค้ดเดียวกันซ้ำ'),
  modifierGroupIds: modifierGroupIdsSchema,
});

/** ค่าที่ผู้ใช้กำหนดได้ทั้งหมดของสินค้าหนึ่งตัว ต้นทุน `null` คือยังไม่ได้ใส่ */
export const productValuesSchema = productFields.extend({ costSatang: amount.nullable() });

/** แอปสร้างรหัสเอง การส่งซ้ำจึงได้สินค้าตัวเดิม */
export const createProductSchema = z.strictObject({
  id,
  ...productFields.shape,
  costSatang: amount.nullable().default(null),
  categoryId: productFields.shape.categoryId.default(null),
  sku: productFields.shape.sku.default(null),
  sellBy: productFields.shape.sellBy.default('piece'),
  unitName: productFields.shape.unitName.default('ชิ้น'),
  taxCategory: productFields.shape.taxCategory.default('vat'),
  trackStock: productFields.shape.trackStock.default(false),
  lowStockMilli: productFields.shape.lowStockMilli.default(null),
  isAvailable: productFields.shape.isAvailable.default(true),
  barcodes: productFields.shape.barcodes.default([]),
  modifierGroupIds: productFields.shape.modifierGroupIds.default([]),
});

const hasChange = (change: object) => Object.keys(change).length > 1;
const archive = z.strictObject({ rev, archived: z.literal(true) });

/** `rev` คือค่าที่เห็นตอนเริ่มแก้ ถ้าไม่ตรงกับล่าสุดจะไม่บันทึก ต้นทุนที่เคยใส่แล้วลบไม่ได้ */
export const updateProductSchema = z.union([
  archive,
  z
    .strictObject({ rev, ...productFields.partial().shape, costSatang: amount.optional() })
    .refine(hasChange, 'ไม่มีอะไรให้แก้'),
]);

export const productSchema = productValuesSchema.extend({ id, rev, ...onHandSchema.shape });

const categoryName = textLine(60, 'กรุณาใส่ชื่อหมวด', 'ชื่อหมวดยาวเกินไป');
export const createCategorySchema = z.strictObject({ id, name: categoryName });
export const updateCategorySchema = z.union([archive, z.strictObject({ rev, name: categoryName })]);
export const categoryOrderSchema = z.strictObject({ ids: z.array(id).max(MAX_CATEGORIES) });

/** เรียงตามลำดับที่แสดง */
export const categorySchema = z.object({ id, rev, name: z.string() });
export const categoryListSchema = z.object({ categories: z.array(categorySchema) });

export const catalogSchema = categoryListSchema.extend({
  /** จด VAT อยู่ หรือตั้งวันเริ่มจดไว้แล้ว */
  vatRegistered: z.boolean(),
  products: z.array(productSchema),
  modifierGroups: z.array(modifierGroupSchema),
});

export type ProductValues = z.infer<typeof productValuesSchema>;
export type CatalogProduct = z.infer<typeof productSchema>;
export type CatalogCategory = z.infer<typeof categorySchema>;
export type Catalog = z.infer<typeof catalogSchema>;
