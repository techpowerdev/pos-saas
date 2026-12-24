import { z } from 'zod';
import { textLine } from '../platform/index.ts';
import { MAX_PRICE_SATANG } from './price.ts';

/** สองค่านี้คูณกันต้องไม่เกินจำนวนตัวเลือกต่อรายการที่ `orderCreateSchema` รับ */
export const MAX_MODIFIERS = 20;
export const MAX_PRODUCT_MODIFIER_GROUPS = 5;
/** ต่อร้าน */
export const MAX_MODIFIER_GROUPS = 100;

const id = z.uuid().toLowerCase();
const rev = z.int().nonnegative();

const modifierSchema = z.strictObject({
  id,
  name: textLine(60, 'กรุณาใส่ชื่อตัวเลือก', 'ชื่อตัวเลือกยาวเกินไป'),
  /** บวกเพิ่มจากราคาสินค้าต่อหน่วย */
  priceSatang: z.int().min(0).max(MAX_PRICE_SATANG),
  /** หน้าขายเลือกไว้ให้ */
  isDefault: z.boolean(),
  isAvailable: z.boolean(),
});

/** ชื่อที่ดูเหมือนกันบนจอถือว่าซ้ำ แม้มีอักขระล่องหนหรือเว้นวรรคต่างกัน */
const visibleName = (name: string) =>
  name
    .normalize('NFC')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

const groupValues = z.strictObject({
  name: textLine(60, 'กรุณาใส่ชื่อกลุ่ม', 'ชื่อกลุ่มยาวเกินไป'),
  /** 1 คือต้องเลือก */
  minSelect: z.literal([0, 1]),
  maxSelect: z.int().min(1).max(MAX_MODIFIERS),
  /** เรียงตามลำดับที่แสดง */
  modifiers: z
    .array(modifierSchema)
    .min(1, 'ใส่ตัวเลือกอย่างน้อยหนึ่งตัว')
    .max(MAX_MODIFIERS, `มีตัวเลือกได้ไม่เกิน ${MAX_MODIFIERS} ตัวต่อกลุ่ม`)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length)
    .refine(
      (items) => new Set(items.map((item) => visibleName(item.name))).size === items.length,
      'มีตัวเลือกชื่อซ้ำกันในกลุ่มนี้',
    ),
});

type DefaultRule = { minSelect: number; modifiers: readonly { isDefault: boolean }[] };
const hasRightDefault = ({ minSelect, modifiers }: DefaultRule) =>
  modifiers.filter((item) => item.isDefault).length === minSelect;
const DEFAULT_ERROR = 'กลุ่มที่ต้องเลือกต้องมีค่าตั้งต้นหนึ่งตัว ส่วนกลุ่มที่ไม่บังคับต้องไม่มี';

export const modifierGroupValuesSchema = groupValues.refine(hasRightDefault, DEFAULT_ERROR);

/** แอปสร้างรหัสเอง การส่งซ้ำจึงได้กลุ่มเดิม */
export const createModifierGroupSchema = groupValues
  .extend({ id })
  .refine(hasRightDefault, DEFAULT_ERROR);

/** ส่งทั้งกลุ่มทุกครั้ง ตัวเลือกที่ไม่อยู่ในรายการคือเลิกใช้ */
export const updateModifierGroupSchema = z.union([
  z.strictObject({
    rev,
    archived: z.literal(true),
    /** จำนวนเมนูที่ผู้ใช้เห็นตอนยืนยัน การผูกกับเมนูไม่เปลี่ยน `rev` ของกลุ่ม */
    affectedProducts: z.int().nonnegative(),
  }),
  groupValues.extend({ rev }).refine(hasRightDefault, DEFAULT_ERROR),
]);

export const modifierGroupSchema = z.object({ ...groupValues.shape, id, rev });

/** กลุ่มที่สินค้าใช้ ตามลำดับที่แสดง */
export const modifierGroupIdsSchema = z
  .array(id)
  .max(MAX_PRODUCT_MODIFIER_GROUPS, `สินค้าหนึ่งตัวใช้ได้ไม่เกิน ${MAX_PRODUCT_MODIFIER_GROUPS} กลุ่ม`)
  .refine((ids) => new Set(ids).size === ids.length, 'ใส่กลุ่มเดียวกันซ้ำ');

export type ModifierGroupValues = z.infer<typeof modifierGroupValuesSchema>;
export type CatalogModifierGroup = z.infer<typeof modifierGroupSchema>;
