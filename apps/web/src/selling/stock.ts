import { isLow } from '@pos/core';
import { formatQuantity } from '../platform/index.ts';
import { type CartLine, type LocalStock, onHandOf } from '../sync/index.ts';
import type { Product } from './catalog.ts';

/** คงเหลือของสินค้าแต่ละตัว หนึ่งในพันของหน่วยขาย */
export type OnHandByProduct = ReadonlyMap<string, number>;

/** สินค้าที่ใกล้หมด */
export function lowOnHand(products: readonly Product[], stock: LocalStock): OnHandByProduct {
  const low = new Map<string, number>();
  for (const product of products) {
    const onHand = onHandOf(stock, product.id);
    if (onHand !== null && isLow(product, onHand)) low.set(product.id, onHand);
  }
  return low;
}

/** สินค้าที่ทุกแถวในบิลรวมกันเกินคงเหลือ ไม่รู้ยอดหรือไม่ตัดสต๊อกคือไม่เตือน */
export function oversoldOnHand(
  lines: readonly CartLine[],
  products: ReadonlyMap<string, Product>,
  stock: LocalStock,
): OnHandByProduct {
  const inCart = new Map<string, number>();
  for (const { productId, qtyMilli } of lines) {
    inCart.set(productId, (inCart.get(productId) ?? 0) + qtyMilli);
  }
  const oversold = new Map<string, number>();
  for (const [productId, qtyMilli] of inCart) {
    const onHand = products.get(productId)?.trackStock ? onHandOf(stock, productId) : null;
    if (onHand !== null && qtyMilli > onHand) oversold.set(productId, onHand);
  }
  return oversold;
}

export const oversoldText = (onHandMilli: number) =>
  onHandMilli > 0
    ? `เหลือในสต๊อก ${formatQuantity(onHandMilli)} แต่ขายต่อได้`
    : 'ในสต๊อกไม่เหลือแล้ว แต่ขายต่อได้';
