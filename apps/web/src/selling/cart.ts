import type { Product } from './catalog.ts';

/** หนึ่งแถวในบิล เก็บชื่อและราคาตอนใส่บิล การแก้สินค้าระหว่างนั้นจึงไม่เปลี่ยนยอดที่บอกลูกค้าแล้ว */
export type CartLine = Pick<Product, 'name' | 'sellBy' | 'unitName' | 'taxCategory'> & {
  id: number;
  productId: string;
  unitPriceSatang: number;
  modifiersSatang: number;
  /** หน่วย 1/1000 เช่น 1 ชิ้นคือ 1000 */
  qtyMilli: number;
};

const isSameItem = (line: CartLine, product: Product) =>
  line.sellBy === 'piece' &&
  product.sellBy === 'piece' &&
  line.productId === product.id &&
  line.name === product.name &&
  line.unitPriceSatang === product.priceSatang &&
  line.taxCategory === product.taxCategory;

export function addToCart(
  lines: readonly CartLine[],
  product: Product,
  qtyMilli: number,
): CartLine[] {
  const same = lines.find((line) => isSameItem(line, product));
  if (same) return setQuantity(lines, same.id, same.qtyMilli + qtyMilli);
  return [
    ...lines,
    {
      id: Math.max(0, ...lines.map((line) => line.id)) + 1,
      productId: product.id,
      name: product.name,
      sellBy: product.sellBy,
      unitName: product.unitName,
      taxCategory: product.taxCategory,
      unitPriceSatang: product.priceSatang,
      modifiersSatang: 0,
      qtyMilli,
    },
  ];
}

export const setQuantity = (lines: readonly CartLine[], id: number, qtyMilli: number): CartLine[] =>
  lines.map((line) => (line.id === id ? { ...line, qtyMilli } : line));

export const removeLine = (lines: readonly CartLine[], id: number): CartLine[] =>
  lines.filter((line) => line.id !== id);

/** สินค้าชั่งน้ำหนักหนึ่งแถวนับเป็นหนึ่ง */
const pieces = (line: CartLine) => (line.sellBy === 'weight' ? 1 : line.qtyMilli / 1000);

export const piecesInCart = (lines: readonly CartLine[]) =>
  lines.reduce((total, line) => total + pieces(line), 0);

export function quantityByProduct(lines: readonly CartLine[]): Map<string, number> {
  const quantities = new Map<string, number>();
  for (const line of lines) {
    quantities.set(line.productId, (quantities.get(line.productId) ?? 0) + pieces(line));
  }
  return quantities;
}

/** จำนวนของสินค้าชั่งน้ำหนัก เช่น 0.850 */
export const formatQuantity = (qtyMilli: number) =>
  `${Math.trunc(qtyMilli / 1000)}.${String(qtyMilli % 1000).padStart(3, '0')}`;
