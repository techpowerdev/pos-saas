import type { PullResponse } from '@pos/core';

export type CatalogRows = Pick<PullResponse, 'categories' | 'products' | 'productBarcodes'>;
export type Product = CatalogRows['products'][number];
export type Category = CatalogRows['categories'][number];

export type Catalog = {
  categories: Category[];
  products: Product[];
  byBarcode: Map<string, Product>;
  /** ข้อความที่ใช้ค้นหาของสินค้าแต่ละตัว */
  searchText: Map<string, string>;
};

const searchable = (text: string) => text.normalize('NFC').toLowerCase().replace(/\s+/g, '');

/** เลขเดียวกันอีกรูปแบบ กล้องและเครื่องสแกนบางรุ่นอ่าน UPC 12 หลักเป็น EAN 13 หลักที่เติม 0 ข้างหน้า */
function otherForm(code: string): string | null {
  if (/^\d{12}$/.test(code)) return `0${code}`;
  return /^0\d{12}$/.test(code) ? code.slice(1) : null;
}

const byName = new Intl.Collator('th').compare;

/** เตรียมข้อมูลไว้ครั้งเดียวตอนเปิดหน้า การแตะและค้นหาจึงไม่ต้องอ่านฐานข้อมูล */
export function buildCatalog({ categories, products, productBarcodes }: CatalogRows): Catalog {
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
    codes.set(productId, [...(codes.get(productId) ?? []), barcode, otherForm(barcode) ?? '']);
  }

  return {
    categories: sortedCategories,
    products: products.toSorted(
      (a, b) => orderOf(a) - orderOf(b) || a.sortOrder - b.sortOrder || byName(a.name, b.name),
    ),
    byBarcode,
    searchText: new Map(
      products.map(({ id, name, sku }) => [
        id,
        [name, sku ?? '', ...(codes.get(id) ?? [])].map(searchable).join('\n'),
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
  return byBarcode.get(exact) ?? byBarcode.get(otherForm(exact) ?? '');
}
