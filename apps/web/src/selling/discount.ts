import {
  type Bill,
  calculateBill,
  type Discount,
  discountTotals,
  exceedsDiscountCap,
} from '@pos/core';
import type { Cart } from '../sync/index.ts';

/** คนที่กำลังขาย และเพดานส่วนลดล่าสุดของร้านที่เครื่องรู้ */
export type Seller = { id: string; role: 'owner' | 'cashier'; discountCapBp: number };

/** ขอให้เจ้าของใส่ PIN ได้ `null` เมื่อไม่อนุมัติ */
export type AskOwner = (request: {
  title: string;
  amountSatang: number;
  touchOnly: boolean;
  /** ยกเลิกเมื่อหน้าที่ขอหายไป */
  signal: AbortSignal;
}) => Promise<{ approvedBy: string; approvedAt: string } | null>;

/** ยอดของบิลที่ทำอยู่ รวมส่วนลดทุกแบบ การขออนุมัติส่วนลดดูจากค่าอาหาร จึงไม่ใส่ค่าบริการ */
export const calculateCart = (
  { lines, discount }: Pick<Cart, 'lines' | 'discount'>,
  vatRateBp: number | null,
  serviceChargeBp = 0,
): Bill => calculateBill({ lines, vatRateBp, serviceChargeBp, ...(discount && { discount }) });

export const isOverCap = (bill: Bill, { role, discountCapBp }: Seller): boolean =>
  role !== 'owner' && exceedsDiscountCap(bill, discountCapBp);

/** คิดใหม่ทุกครั้งแทนการจำไว้ เพราะคนขายและเพดานเปลี่ยนได้กลางบิล */
export function needsApproval({ approval }: Cart, bill: Bill, seller: Seller): boolean {
  if (!isOverCap(bill, seller)) return false;
  const { grossSatang, discountSatang } = discountTotals(bill);
  // แอปรุ่นก่อนแก้บิลได้โดยไม่ล้างการอนุมัติ จึงเทียบยอดด้วย
  return approval?.grossSatang !== grossSatang || approval.discountSatang !== discountSatang;
}

/** เช่น "10%" หรือ "20 บาท" */
export const discountText = (discount: Discount): string =>
  discount.type === 'percent'
    ? `${discount.bp / 100}%`
    : `${(discount.satang / 100).toLocaleString('en-US')} บาท`;
