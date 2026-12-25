import {
  type Catalog,
  createProductMatcher,
  createProductSchema,
  nameKey,
  type ProductImport,
  parsePrice,
  productValuesSchema,
  STARTER_MENU,
  STARTER_MODIFIER_GROUPS,
  type StarterGroupKey,
  type StarterItem,
} from '@pos/core';
import { formatPrice } from '../platform/index.ts';

/** เมนูตัวอย่างหนึ่งแถวที่กำลังแก้ */
export type StarterRow = Pick<StarterItem, 'categoryName' | 'groups'> & {
  /** ชื่อเดิมในเมนูตัวอย่าง ใช้เป็นรหัสแถว */
  key: string;
  isIncluded: boolean;
  name: string;
  price: string;
};

export const starterRows = (): StarterRow[] =>
  STARTER_MENU.map(({ name, priceSatang, ...rest }) => ({
    ...rest,
    key: name,
    isIncluded: true,
    name,
    price: formatPrice(priceSatang),
  }));

type ReadyItem = Pick<StarterRow, 'categoryName' | 'groups'> & {
  name: string;
  priceSatang: number;
};
export type StarterCheck = {
  ready: ReadyItem[];
  /** ข้อความใต้ช่องที่ต้องแก้ ตามรหัสแถว */
  errors: ReadonlyMap<string, { name?: string | undefined; price?: string | undefined }>;
  /** แถวที่ร้านมีสินค้าชื่อนี้อยู่แล้ว จึงไม่ถูกเพิ่ม */
  existing: ReadonlySet<string>;
};

const nameSchema = productValuesSchema.shape.name;

/** ตรวจเฉพาะแถวที่เลือก ชื่อที่ซ้ำใช้กฎเดียวกับเซิร์ฟเวอร์ */
export function checkStarter(
  rows: readonly StarterRow[],
  products: Catalog['products'],
): StarterCheck {
  const saved = createProductMatcher();
  for (const product of products) saved.add(product);
  const chosen = createProductMatcher();
  const ready: ReadyItem[] = [];
  const errors = new Map<string, { name?: string | undefined; price?: string | undefined }>();
  const existing = new Set<string>();

  for (const { key, isIncluded, name, price, categoryName, groups } of rows) {
    if (!isIncluded) continue;
    const parsed = nameSchema.safeParse(name);
    const identity = { name, sku: null, barcodes: [] };
    if (parsed.success && saved.find(identity)) {
      existing.add(key);
      continue;
    }
    const priceSatang = parsePrice(price);
    const nameError = !parsed.success
      ? parsed.error.issues[0]?.message
      : chosen.find(identity)
        ? 'ชื่อนี้ซ้ำกับอีกเมนู'
        : undefined;
    const priceError = priceSatang === null ? 'ใส่ราคาเป็นตัวเลข' : undefined;
    chosen.add(identity);
    if (nameError || priceError) errors.set(key, { name: nameError, price: priceError });
    else if (parsed.success && priceSatang !== null) {
      ready.push({ name: parsed.data, priceSatang, categoryName, groups });
    }
  }
  return { ready, errors, existing };
}

const newId = (): string => crypto.randomUUID();

/** ชุดที่ส่งได้ ใช้หมวดเดิมที่ชื่อตรงกัน ส่วนกลุ่มตัวเลือกสร้างใหม่เฉพาะที่ใช้ */
export function buildStarter(
  ready: readonly ReadyItem[],
  savedCategories: Catalog['categories'],
): ProductImport {
  const categoryIds = new Map(savedCategories.map(({ id, name }) => [nameKey(name), id]));
  const categories: ProductImport['categories'] = [];
  for (const { categoryName } of ready) {
    if (categoryIds.has(nameKey(categoryName))) continue;
    const category = { id: newId(), name: categoryName };
    categories.push(category);
    categoryIds.set(nameKey(categoryName), category.id);
  }

  const used = new Set(ready.flatMap(({ groups }) => groups));
  const groupIds = new Map<StarterGroupKey, string>([...used].map((key) => [key, newId()]));
  const modifierGroups = [...groupIds].map(([key, id]) => {
    const { name, minSelect, options } = STARTER_MODIFIER_GROUPS[key];
    const modifiers = options.map((option, index) => ({
      ...option,
      id: newId(),
      isDefault: minSelect === 1 && index === 0,
      isAvailable: true,
    }));
    return { id, name, minSelect, maxSelect: 1, modifiers };
  });

  return {
    id: newId(),
    source: 'starter_menu',
    categories,
    modifierGroups,
    products: ready.map(({ name, priceSatang, categoryName, groups }) => {
      const {
        lowStockMilli: _lowStock,
        isAvailable: _available,
        ...product
      } = createProductSchema.parse({
        id: newId(),
        name,
        priceSatang,
        categoryId: categoryIds.get(nameKey(categoryName)) ?? null,
        modifierGroupIds: groups.flatMap((key) => groupIds.get(key) ?? []),
      });
      return { ...product, openingMilli: null };
    }),
  };
}
