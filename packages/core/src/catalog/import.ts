import { z } from 'zod';
import { otherBarcodeForm } from './barcode.ts';
import {
  createCategorySchema,
  createProductSchema,
  MAX_CATEGORIES,
  MAX_PRODUCTS,
} from './contract.ts';
import { createModifierGroupSchema, MAX_MODIFIER_GROUPS } from './modifiers.ts';
import { MAX_STOCK_MILLI } from './stock.ts';

/**
 * ฐานข้อมูลเขียนช้าลงตามจำนวนแถวต่อครั้ง จำนวนนี้ยังเสร็จทันเวลาที่แอปรอคำตอบ
 * นับรวมการผูกกลุ่มตัวเลือกกับสินค้า ซึ่งเขียนสินค้าละหลายแถวเหมือนกัน
 */
export const MAX_IMPORT_BARCODES = 10_000;

/** บาร์โค้ดทุกรูปแบบของเลขเดียวกันได้ค่าเดียว */
export const barcodeKey = (code: string) =>
  code.length === 12 ? (otherBarcodeForm(code) ?? code) : code;

const isUnique = (values: readonly string[]) => new Set(values).size === values.length;

const importedProductSchema = createProductSchema
  .omit({ lowStockMilli: true, isAvailable: true })
  .extend({
    /** ยอดตั้งต้น `null` คือไม่รู้ยอด */
    openingMilli: z.int().min(0).max(MAX_STOCK_MILLI).nullable().default(null),
  })
  .refine(
    ({ openingMilli, trackStock }) => openingMilli === null || trackStock,
    'สินค้าที่มียอดตั้งต้นต้องตัดสต๊อก',
  )
  .refine(
    ({ openingMilli, sellBy }) => sellBy === 'weight' || (openingMilli ?? 0) % 1000 === 0,
    'สินค้าที่ขายเป็นชิ้นต้องใส่เป็นจำนวนเต็ม',
  )
  .refine(
    ({ sellBy, modifierGroupIds }) => sellBy === 'piece' || modifierGroupIds.length === 0,
    'สินค้าที่ขายตามน้ำหนักใช้ตัวเลือกไม่ได้',
  );

/** รายการมาจากไหน ใช้บอกในประวัติ */
export const IMPORT_SOURCES = ['excel', 'starter_menu'] as const;

/** นำเข้าทั้งชุดในครั้งเดียว แอปสร้างทุกรหัสเอง ส่งชุดเดิมซ้ำจึงได้ผลเดิม */
export const productImportSchema = z
  .strictObject({
    id: z.uuid(),
    source: z.enum(IMPORT_SOURCES).default('excel'),
    /** หมวดใหม่ที่สินค้าในชุดนี้ใช้ */
    categories: z.array(createCategorySchema).max(MAX_CATEGORIES),
    /** กลุ่มตัวเลือกใหม่ที่สินค้าในชุดนี้ใช้ */
    modifierGroups: z.array(createModifierGroupSchema).max(MAX_MODIFIER_GROUPS).default([]),
    products: z.array(importedProductSchema).min(1).max(MAX_PRODUCTS),
  })
  .refine(
    ({ categories, modifierGroups, products }) =>
      isUnique(modifierGroups.map(({ id }) => id)) &&
      isUnique(modifierGroups.flatMap(({ modifiers }) => modifiers.map(({ id }) => id))) &&
      isUnique(categories.map(({ id }) => id)) &&
      isUnique(categories.map(({ name }) => nameKey(name))) &&
      isUnique(products.map(({ id }) => id)) &&
      isUnique(products.flatMap(({ sku }) => sku ?? [])) &&
      isUnique(products.flatMap(({ barcodes }) => barcodes.map(barcodeKey))),
    'มีรายการซ้ำกันในชุดที่นำเข้า',
  )
  .refine(
    ({ products }) =>
      products.reduce(
        (total, { barcodes, modifierGroupIds }) =>
          total + barcodes.length + modifierGroupIds.length,
        0,
      ) <= MAX_IMPORT_BARCODES,
    'บาร์โค้ดและตัวเลือกในชุดที่นำเข้ามากเกินไป',
  );
export type ProductImport = z.infer<typeof productImportSchema>;

export const importResultSchema = z.object({ productCount: z.int().nonnegative() });
export type ImportResult = z.infer<typeof importResultSchema>;

/** ชื่อที่คนถือว่าเหมือนกัน ไม่สนใจตัวพิมพ์ใหญ่เล็กและจำนวนช่องว่าง */
export const nameKey = (name: string) =>
  name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/** สิ่งที่ทำให้รู้ว่าเป็นสินค้าตัวเดียวกัน */
export type SameBy = 'barcode' | 'sku' | 'name';
type Identity = { name: string; sku: string | null; barcodes: readonly string[] };

/**
 * หาว่าสินค้าเป็นตัวเดียวกับตัวที่ใส่ไว้ก่อนหรือไม่ แอปและเซิร์ฟเวอร์ใช้กฎเดียวกัน
 * ดูบาร์โค้ดหรือรหัสสินค้าก่อน ดูชื่อเมื่อฝั่งใดฝั่งหนึ่งไม่มีทั้งสองอย่าง
 */
export function createProductMatcher<Product extends Identity>() {
  const byCode = new Map<string, Product>();
  const byName = new Map<string, { any: Product; withoutCode: Product | undefined }>();
  const codesOf = ({ sku, barcodes }: Identity) => [
    ...barcodes.map((code) => ({ by: 'barcode' as const, key: `barcode:${barcodeKey(code)}` })),
    ...(sku ? [{ by: 'sku' as const, key: `sku:${sku}` }] : []),
  ];
  return {
    add(product: Product): void {
      const codes = codesOf(product);
      for (const { key } of codes) if (!byCode.has(key)) byCode.set(key, product);
      const key = nameKey(product.name);
      const known = byName.get(key);
      byName.set(key, {
        any: known?.any ?? product,
        withoutCode: known?.withoutCode ?? (codes.length === 0 ? product : undefined),
      });
    },
    find(product: Identity): { product: Product; by: SameBy } | undefined {
      const codes = codesOf(product);
      for (const { by, key } of codes) {
        const found = byCode.get(key);
        if (found) return { product: found, by };
      }
      const sameName = byName.get(nameKey(product.name));
      const found = codes.length === 0 ? sameName?.any : sameName?.withoutCode;
      return found && { product: found, by: 'name' };
    },
  };
}

/** ห่างกันเท่านี้คือความเพี้ยนของเลขทศนิยมใน Excel ไม่ใช่เศษที่คนใส่ */
const FLOAT_NOISE = 1e-6;

/**
 * ตัวเลขจากไฟล์เป็นข้อความแบบที่คนพิมพ์ เช่น 19.989999999999998 เป็น "19.99"
 * ถ้ามีเศษเกิน `decimals` จริง ให้ข้อความที่ตัวแปลงราคาและจำนวนไม่รับ
 */
export function typedNumber(value: number, decimals: number): string {
  const typed = value.toFixed(decimals);
  return String(Math.abs(value - Number(typed)) < FLOAT_NOISE ? Number(typed) : value);
}
