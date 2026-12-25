import type { PaymentAmount, RefundMethod, RefundQuantity, RefundReason } from '@pos/core';
import type { BillDetail } from '../sync/index.ts';

const PIECE_MILLI = 1000;

/** รายการในบิลที่ยังเลือกคืนได้หรือคืนหมดแล้ว */
export type DraftLine = Pick<
  BillDetail['order']['lines'][number],
  'name' | 'sellBy' | 'unitName'
> & {
  lineNo: number;
  modifiers: string;
  leftMilli: number;
  /** ของชั่งน้ำหนักคืนได้เฉพาะทั้งหมดที่เหลือ */
  isWhole: boolean;
};

export const draftLines = ({ order, refunded }: Pick<BillDetail, 'order' | 'refunded'>) =>
  order.lines.map(({ name, sellBy, unitName, modifiers, qtyMilli }, index) => {
    const lineNo = index + 1;
    const doneMilli = refunded.find((line) => line.lineNo === lineNo)?.qtyMilli ?? 0;
    const leftMilli = qtyMilli - doneMilli;
    return {
      ...{ lineNo, name, sellBy, unitName, leftMilli },
      modifiers: modifiers.map((modifier) => modifier.name).join(', '),
      isWhole: sellBy === 'weight' || leftMilli % PIECE_MILLI !== 0,
    } satisfies DraftLine;
  });

/** จำนวนที่เลือกคืนแยกตามลำดับรายการ หน่วย 1/1000 */
export type Picked = Readonly<Record<number, number>>;

export const pickAll = (lines: readonly DraftLine[]): Picked =>
  Object.fromEntries(lines.map(({ lineNo, leftMilli }) => [lineNo, leftMilli]));

/** ไม่เกินที่เหลือ แม้ยอดที่เหลือลดลงหลังเลือกไปแล้ว */
export const pickedMilli = (picked: Picked, { lineNo, leftMilli }: DraftLine): number =>
  Math.min(picked[lineNo] ?? 0, leftMilli);

export const pickedLines = (picked: Picked, lines: readonly DraftLine[]): RefundQuantity[] =>
  lines.flatMap((line) => {
    const qtyMilli = pickedMilli(picked, line);
    return qtyMilli > 0 ? [{ lineNo: line.lineNo, qtyMilli }] : [];
  });

/** วิธีที่ลูกค้าจ่ายมากที่สุด พร้อมเพย์คืนด้วยการโอน */
export function usualMethod(
  payments: readonly Pick<PaymentAmount, 'method' | 'amountSatang'>[],
): RefundMethod {
  const totals: Record<RefundMethod, number> = { cash: 0, transfer: 0, card: 0 };
  for (const { method, amountSatang } of payments) {
    totals[method === 'promptpay' ? 'transfer' : method] += amountSatang;
  }
  if (totals.transfer > totals.cash) return totals.card > totals.transfer ? 'card' : 'transfer';
  return totals.card > totals.cash ? 'card' : 'cash';
}

/** `fresh` คือยังไม่ได้ทำหรือขายต่อได้ `used` คือเกิดต้นทุนแล้ว */
export type GoodsState = 'fresh' | 'used';

/** ไม่เดาแทนคนขาย ยกเว้นของที่มีปัญหาซึ่งขายต่อไม่ได้ `null` คือยังไม่ได้ตอบ */
export const goodsAfter = (reason: RefundReason, goods: GoodsState | null): GoodsState | null =>
  reason === 'defective' ? 'used' : goods;
