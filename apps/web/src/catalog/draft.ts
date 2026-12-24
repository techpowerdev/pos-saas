import {
  type CatalogProduct,
  type ProductValues,
  parsePrice,
  productValuesSchema,
} from '@pos/core';
import { formatBaht } from '../platform/index.ts';

/** ค่าในหน้าแก้สินค้า ส่วนหมดชั่วคราวตั้งจากหน้ารายการ การแก้ที่นี่จึงต้องไม่แตะค่านั้น */
export type FormValues = Omit<ProductValues, 'isAvailable'>;

/** ข้อความในช่องกรอก */
export type Draft = Omit<FormValues, 'priceSatang' | 'costSatang' | 'sku'> & {
  price: string;
  cost: string;
  sku: string;
};

export const PIECE_UNIT = 'ชิ้น';
export const WEIGHT_UNIT = 'กก.';

export const EMPTY_DRAFT: Draft = {
  name: '',
  categoryId: null,
  sku: '',
  price: '',
  cost: '',
  sellBy: 'piece',
  unitName: PIECE_UNIT,
  taxCategory: 'vat',
  trackStock: false,
  barcodes: [''],
  modifierGroupIds: [],
};

const formSchema = productValuesSchema.omit({ isAvailable: true });
const FIELDS = Object.keys(formSchema.shape) as (keyof FormValues)[];

const pick = (values: FormValues, fields: readonly (keyof FormValues)[]): Partial<FormValues> =>
  Object.fromEntries(fields.map((field) => [field, values[field]]));

export const valuesOf = (product: CatalogProduct) => pick(product, FIELDS) as FormValues;

export function draftOf({ priceSatang, costSatang, sku, barcodes, ...rest }: FormValues): Draft {
  return {
    ...rest,
    price: formatBaht(priceSatang),
    cost: costSatang === null ? '' : formatBaht(costSatang),
    sku: sku ?? '',
    barcodes: barcodes.length > 0 ? barcodes : [''],
  };
}

export type DraftErrors = Partial<Record<keyof FormValues, string>>;

export const PRICE_ERROR = 'ใส่เป็นตัวเลขไม่เกิน 1,000,000 เช่น 65 หรือ 19.50';

/** ตรวจทุกช่องและแปลงเป็นค่าที่ส่งได้ `hasSavedCost` คือเซิร์ฟเวอร์มีหรืออาจมีต้นทุนของสินค้านี้แล้ว */
export function checkDraft(
  draft: Draft,
  hasSavedCost: boolean,
): { values: FormValues; errors?: never } | { values?: never; errors: DraftErrors } {
  const { price, cost, sku, barcodes, ...rest } = draft;
  const priceSatang = parsePrice(price);
  const costSatang = cost.trim() === '' ? null : parsePrice(cost);
  const errors: DraftErrors = {};
  if (priceSatang === null) errors.priceSatang = PRICE_ERROR;
  if (cost.trim() !== '' && costSatang === null) errors.costSatang = PRICE_ERROR;
  if (cost.trim() === '' && hasSavedCost) {
    errors.costSatang = 'ลบต้นทุนที่เคยใส่ไม่ได้ ถ้าไม่มีต้นทุนให้ใส่ 0';
  }
  const result = formSchema.safeParse({
    ...rest,
    priceSatang: priceSatang ?? 0,
    costSatang,
    sku: sku.trim() || null,
    barcodes: barcodes.filter((code) => code.trim() !== ''),
  });
  for (const { path, message } of result.error?.issues ?? []) {
    errors[path[0] as keyof FormValues] ??= message;
  }
  if (!result.success || Object.keys(errors).length > 0) return { errors };
  return { values: result.data };
}

/** ลำดับของบาร์โค้ดไม่มีความหมาย ส่วนลำดับของกลุ่มตัวเลือกคือลำดับบนหน้าขาย */
const comparable = (values: FormValues, field: keyof FormValues) =>
  JSON.stringify(field === 'barcodes' ? values.barcodes.toSorted() : values[field]);

export const differentFields = (a: FormValues, b: FormValues): (keyof FormValues)[] =>
  FIELDS.filter((field) => comparable(a, field) !== comparable(b, field));

/** เฉพาะช่องที่ `mine` ต่างจาก `base` */
export const changesFrom = (base: FormValues, mine: FormValues): Partial<FormValues> =>
  pick(mine, differentFields(base, mine));

/** ค่าล่าสุด ทับด้วยช่องที่ผู้ใช้แก้เอง ถ้าไม่มี `base` คือทุกช่องเป็นของผู้ใช้ */
export const mergeChanges = (
  base: FormValues | null,
  mine: FormValues,
  latest: FormValues,
): FormValues => (base ? { ...latest, ...changesFrom(base, mine) } : mine);
