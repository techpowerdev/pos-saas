import type { PaymentAmount } from '../selling/index.ts';
import type { RefundMethod } from '../sync/index.ts';

/** สิ่งที่ต้องใช้จากบิลหนึ่งใบ */
export type ShiftOrder = {
  totalSatang: number;
  payments: readonly Pick<PaymentAmount, 'method' | 'amountSatang'>[];
};

export type ShiftSales = {
  billCount: number;
  totalSatang: number;
  /** ยอดที่รับแยกตามวิธี เงินสดไม่รวมเงินทอน */
  receivedSatang: Record<PaymentAmount['method'], number>;
};

export function sumShiftSales(orders: Iterable<ShiftOrder>): ShiftSales {
  const receivedSatang = { cash: 0, promptpay: 0, transfer: 0, card: 0 };
  let billCount = 0;
  let totalSatang = 0;
  for (const order of orders) {
    billCount += 1;
    totalSatang += order.totalSatang;
    for (const { method, amountSatang } of order.payments) receivedSatang[method] += amountSatang;
  }
  return { billCount, totalSatang, receivedSatang };
}

/** ธนบัตรและเหรียญที่ใช้จริง เรียงจากค่ามาก */
export const CASH_DENOMINATIONS = [
  100_000, 50_000, 10_000, 5000, 2000, 1000, 500, 200, 100, 50, 25,
] as const;
export type CashDenomination = (typeof CASH_DENOMINATIONS)[number];

/** ชนิดที่ไม่ได้นับถือเป็น 0 */
export const sumCash = (counts: Readonly<Partial<Record<CashDenomination, number>>>): number =>
  CASH_DENOMINATIONS.reduce((sum, value) => sum + value * (counts[value] ?? 0), 0);

export type CashMovementTotals = { payInSatang: number; payOutSatang: number };

/** เงินเข้าและเงินออกแยกกัน รายการที่แก้ด้วยทางตรงข้ามจึงยังเห็นทั้งคู่ */
export function sumCashMovements(
  movements: Iterable<{ kind: 'pay_in' | 'pay_out'; amountSatang: number }>,
): CashMovementTotals {
  const totals = { payInSatang: 0, payOutSatang: 0 };
  for (const { kind, amountSatang } of movements) {
    totals[kind === 'pay_in' ? 'payInSatang' : 'payOutSatang'] += amountSatang;
  }
  return totals;
}

/** โอนคืนและคืนเข้าบัตรไม่ออกจากลิ้นชัก */
export const sumCashRefunds = (
  refunds: readonly { method: RefundMethod; totalSatang: number }[],
): number =>
  refunds.reduce(
    (total, { method, totalSatang }) => (method === 'cash' ? total + totalSatang : total),
    0,
  );

type DrawerCash = {
  openingFloatSatang: number;
  /** เงินสดที่เป็นยอดขาย ไม่ใช่เงินที่ลูกค้ายื่น */
  cashSalesSatang: number;
  /** เงินสดที่จ่ายคืนลูกค้าในกะนี้ บิลเดิมอาจขายในกะอื่น */
  cashRefundsSatang: number;
} & CashMovementTotals;

/**
 * เงินสดที่ควรมีในลิ้นชัก สูตรนี้มีที่เดียว ทั้งเครื่องและเซิร์ฟเวอร์ใช้ร่วมกัน (ADR D2-01)
 */
export const expectedCash = (cash: DrawerCash): number =>
  cash.openingFloatSatang +
  cash.cashSalesSatang -
  cash.cashRefundsSatang +
  cash.payInSatang -
  cash.payOutSatang;

/** ติดลบคือเงินขาด */
export const cashDifference = (cash: { countedSatang: number; expectedSatang: number }): number =>
  cash.countedSatang - cash.expectedSatang;
