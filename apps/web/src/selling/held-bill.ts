import { MoneyError } from '@pos/core';
import type { Cart, HeldBill } from '../sync/index.ts';
import { saleTime, saleTimeIso } from '../sync/index.ts';
import { calculateCart } from './discount.ts';

/**
 * ราคารวม VAT แล้ว ยอดจึงไม่ขึ้นกับอัตราของวันนี้
 * `null` คือแอปรุ่นนี้อ่านบิลไม่ได้ จึงห้ามเดายอด
 */
export function heldTotal(bill: Pick<Cart, 'lines' | 'discount'>): number | null {
  try {
    return calculateCart(bill, null).totalSatang;
  } catch (error) {
    if (error instanceof MoneyError) return null;
    throw error;
  }
}

/** เช่น "ลาเต้ ×2, กล้วยน้ำว้า" สินค้าชั่งน้ำหนักไม่มีจำนวน */
export const heldItemsText = ({ lines }: Pick<Cart, 'lines'>): string =>
  lines
    .map(({ name, sellBy, qtyMilli }) =>
      sellBy === 'weight' ? name : `${name} ×${qtyMilli / 1000}`,
    )
    .join(', ');

const TIME_PARTS = { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' } as const;
const clockFormat = new Intl.DateTimeFormat('th-TH', TIME_PARTS);
const dateFormat = new Intl.DateTimeFormat('th-TH', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Asia/Bangkok',
});

/** มีวันที่เมื่อพักไว้ตั้งแต่วันก่อน */
export function heldAtText(heldAt: string, now = saleTime()): string {
  const time = new Date(heldAt);
  const date = dateFormat.format(time);
  const clock = `${clockFormat.format(time)} น.`;
  return date === dateFormat.format(now) ? clock : `${date} ${clock}`;
}

export const newHeldBill = (cart: Cart): HeldBill => ({
  ...cart,
  id: crypto.randomUUID(),
  heldAt: saleTimeIso(),
});
