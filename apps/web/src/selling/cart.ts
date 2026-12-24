import { sumModifiers } from '@pos/core';
import type { CartLine, CartModifier } from '../sync/index.ts';
import type { Product } from './catalog.ts';

type Modifiers = readonly CartModifier[];

const isSameModifiers = (a: Modifiers, b: Modifiers) =>
  a.length === b.length &&
  a.every((item, index) => {
    const other = b[index];
    return (
      item.id === other?.id && item.name === other.name && item.priceSatang === other.priceSatang
    );
  });

const isSameItem = (line: CartLine, product: Product, modifiers: Modifiers) =>
  line.sellBy === 'piece' &&
  product.sellBy === 'piece' &&
  line.productId === product.id &&
  line.name === product.name &&
  line.unitPriceSatang === product.priceSatang &&
  line.taxCategory === product.taxCategory &&
  isSameModifiers(line.modifiers ?? [], modifiers);

/** `modifiers` เรียงตามที่แสดงในหน้าต่างตัวเลือก */
export function addToCart(
  lines: readonly CartLine[],
  product: Product,
  qtyMilli: number,
  modifiers: Modifiers = [],
): CartLine[] {
  const same = lines.find((line) => isSameItem(line, product, modifiers));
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
      modifiers,
      modifiersSatang: sumModifiers(modifiers),
      qtyMilli,
    },
  ];
}

export const setQuantity = (lines: readonly CartLine[], id: number, qtyMilli: number): CartLine[] =>
  lines.map((line) => (line.id === id ? { ...line, qtyMilli } : line));

export const removeLine = (lines: readonly CartLine[], id: number): CartLine[] =>
  lines.filter((line) => line.id !== id);

/** ชื่อตัวเลือกของแถวนี้ เช่น "ใหญ่, หวานน้อย" ว่างเมื่อไม่มีตัวเลือก */
export const modifierNames = ({ modifiers = [] }: CartLine) =>
  modifiers.map(({ name }) => name).join(', ');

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
