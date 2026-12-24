import { otherBarcodeForm, type PullResponse } from '@pos/core';

export type CatalogRows = Pick<
  PullResponse,
  | 'categories'
  | 'products'
  | 'productBarcodes'
  | 'modifierGroups'
  | 'modifiers'
  | 'productModifierGroups'
>;
export type Product = CatalogRows['products'][number];
export type Category = CatalogRows['categories'][number];
export type Modifier = CatalogRows['modifiers'][number];
/** กลุ่มพร้อมตัวเลือกเรียงตามที่แสดง */
export type ModifierGroup = CatalogRows['modifierGroups'][number] & { modifiers: Modifier[] };

export type Catalog = {
  categories: Category[];
  products: Product[];
  byId: Map<string, Product>;
  byBarcode: Map<string, Product>;
  /** ข้อความที่ใช้ค้นหาของสินค้าแต่ละตัว */
  searchText: Map<string, string>;
  /** กลุ่มตัวเลือกของสินค้า สินค้าที่ไม่มีตัวเลือกไม่อยู่ในนี้ */
  modifierGroups: Map<string, ModifierGroup[]>;
};

/** ข้อความที่ค้นหาได้ ไม่สนใจตัวพิมพ์ใหญ่เล็กและช่องว่าง */
export const searchable = (text: string) => text.normalize('NFC').toLowerCase().replace(/\s+/g, '');

export const byName = new Intl.Collator('th').compare;

type Searchable = { name: string; sku: string | null; barcodes: readonly string[] };

/** ชื่อ รหัสสินค้า และบาร์โค้ดทุกรูปแบบของสินค้าหนึ่งตัว ใช้คู่กับ `searchable` ของคำค้น */
export const searchTextOf = ({ name, sku, barcodes }: Searchable) =>
  [name, sku ?? '', ...barcodes.flatMap((code) => [code, otherBarcodeForm(code) ?? ''])]
    .map(searchable)
    .join('\n');

type ModifierRows = Pick<CatalogRows, 'modifierGroups' | 'modifiers' | 'productModifierGroups'>;

const bySortOrder = (a: { sortOrder: number }, b: { sortOrder: number }) =>
  a.sortOrder - b.sortOrder;

function groupsByProduct(rows: ModifierRows): Map<string, ModifierGroup[]> {
  const groups = new Map(
    rows.modifierGroups.map((group): [string, ModifierGroup] => [
      group.id,
      { ...group, modifiers: [] },
    ]),
  );
  for (const modifier of rows.modifiers.toSorted(bySortOrder)) {
    groups.get(modifier.groupId)?.modifiers.push(modifier);
  }
  const byProduct = new Map<string, ModifierGroup[]>();
  for (const { productId, groupId } of rows.productModifierGroups.toSorted(bySortOrder)) {
    const group = groups.get(groupId);
    if (!group?.modifiers.length) continue;
    byProduct.set(productId, [...(byProduct.get(productId) ?? []), group]);
  }
  return byProduct;
}

/** เตรียมข้อมูลไว้ครั้งเดียวตอนเปิดหน้า การแตะและค้นหาจึงไม่ต้องอ่านฐานข้อมูล */
export function buildCatalog(rows: CatalogRows): Catalog {
  const { categories, products, productBarcodes } = rows;
  const sortedCategories = categories.toSorted(
    (a, b) => a.sortOrder - b.sortOrder || byName(a.name, b.name),
  );
  const categoryOrder = new Map(sortedCategories.map(({ id }, index) => [id, index]));
  const orderOf = ({ categoryId }: Product) =>
    categoryOrder.get(categoryId ?? '') ?? categoryOrder.size;
  const byId = new Map(products.map((product) => [product.id, product]));

  const byBarcode = new Map<string, Product>();
  const codes = new Map<string, string[]>();
  for (const { productId, barcode } of productBarcodes) {
    const product = byId.get(productId);
    if (!product) continue;
    byBarcode.set(barcode, product);
    codes.set(productId, [...(codes.get(productId) ?? []), barcode]);
  }

  return {
    categories: sortedCategories,
    products: products.toSorted(
      (a, b) => orderOf(a) - orderOf(b) || a.sortOrder - b.sortOrder || byName(a.name, b.name),
    ),
    byId,
    byBarcode,
    modifierGroups: groupsByProduct(rows),
    searchText: new Map(
      products.map((product) => [
        product.id,
        searchTextOf({ ...product, barcodes: codes.get(product.id) ?? [] }),
      ]),
    ),
  };
}

/** คำค้นหาครอบคลุมทุกหมวด */
export function listProducts(
  { products, searchText }: Catalog,
  categoryId: string | null,
  query: string,
): Product[] {
  const wanted = searchable(query);
  if (wanted) return products.filter(({ id }) => searchText.get(id)?.includes(wanted));
  return categoryId === null
    ? products
    : products.filter((product) => product.categoryId === categoryId);
}

/** เลขที่ตรงทุกตัวมาก่อน เพราะร้านอาจมีสินค้าสองตัวที่ใช้เลขเดียวกันคนละรูปแบบ */
export function findByBarcode({ byBarcode }: Catalog, code: string): Product | undefined {
  const exact = code.trim();
  return byBarcode.get(exact) ?? byBarcode.get(otherBarcodeForm(exact) ?? '');
}
