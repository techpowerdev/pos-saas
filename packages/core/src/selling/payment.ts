import { MoneyError } from '../receipt-tax/index.ts';

/** รับได้ไม่เกินนี้ต่อบิล ยอดสุดท้ายต้องครบบิล ไม่งั้นบิลนั้นจะปิดไม่ได้ */
export const MAX_PAYMENTS = 10;

/** ยอดที่รับแล้ว `amountSatang` คือส่วนที่เป็นยอดขาย ไม่รวมเงินทอน */
export type PaymentAmount = {
  method: 'cash' | 'promptpay' | 'transfer' | 'card';
  amountSatang: number;
  /** เงินที่ลูกค้ายื่น มีค่าเฉพาะเงินสด */
  tenderedSatang: number | null;
};

export type PaymentTotals = {
  receivedSatang: number;
  /** ติดลบเมื่อบิลถูกแก้หลังรับเงินแล้ว ต้องลบยอดที่รับก่อนปิดบิล */
  remainingSatang: number;
  changeSatang: number;
};

export function paymentTotals(
  totalSatang: number,
  payments: readonly PaymentAmount[],
): PaymentTotals {
  let receivedSatang = 0;
  let changeSatang = 0;
  for (const { amountSatang, tenderedSatang } of payments) {
    receivedSatang += amountSatang;
    changeSatang += (tenderedSatang ?? amountSatang) - amountSatang;
  }
  return { receivedSatang, remainingSatang: totalSatang - receivedSatang, changeSatang };
}

/**
 * แปลงเงินที่ลูกค้าให้เป็นยอดที่รับ เงินทอนเกิดจากเงินสดเท่านั้น
 * `null` คือรับไม่ได้: ไม่มียอด เกินยอดที่เหลือโดยไม่ใช่เงินสด หรือรับครบจำนวนครั้งแล้วยังไม่พอ
 */
export function receivePayment(input: {
  totalSatang: number;
  payments: readonly PaymentAmount[];
  method: PaymentAmount['method'];
  offeredSatang: number;
  /** ยอดของคนนี้เมื่อหารเท่ากัน ต้องรับให้ครบในครั้งเดียว เงินสดที่เกินเป็นเงินทอนของคนนี้ */
  shareSatang?: number | undefined;
}): PaymentAmount | null {
  const { totalSatang, payments, method, offeredSatang, shareSatang } = input;
  if (!Number.isSafeInteger(offeredSatang) || offeredSatang < 0) {
    throw new MoneyError('invalid_amount', 'offeredSatang');
  }
  const { remainingSatang } = paymentTotals(totalSatang, payments);
  if (offeredSatang === 0 || remainingSatang <= 0) return null;
  const dueSatang = Math.min(shareSatang ?? remainingSatang, remainingSatang);
  if (shareSatang !== undefined && offeredSatang < dueSatang) return null;
  const isLast = payments.length + 1 >= MAX_PAYMENTS;
  if (isLast && Math.min(offeredSatang, dueSatang) < remainingSatang) return null;
  if (method === 'cash') {
    const amountSatang = Math.min(offeredSatang, dueSatang);
    return { method, amountSatang, tenderedSatang: offeredSatang };
  }
  if (offeredSatang > dueSatang) return null;
  return { method, amountSatang: offeredSatang, tenderedSatang: null };
}

const BAHT = 100;

/**
 * ยอดของแต่ละคนเมื่อหารยอดที่เหลือเท่ากัน เป็นบาทเต็มโดยปัดขึ้น คนสุดท้ายจ่ายที่เหลือทั้งหมด (ADR R4-02)
 * `null` คือยอดน้อยจนบางคนไม่ต้องจ่าย ต้องลดจำนวนคน
 */
export function shareEqually(remainingSatang: number, people: number): number[] | null {
  if (!Number.isSafeInteger(remainingSatang) || remainingSatang < 0) {
    throw new MoneyError('invalid_amount', 'remainingSatang');
  }
  if (!Number.isInteger(people) || people < 1 || people > MAX_PAYMENTS) {
    throw new MoneyError('invalid_quantity', 'people');
  }
  const shares: number[] = [];
  let left = remainingSatang;
  for (let waiting = people; waiting > 1; waiting -= 1) {
    const share = Math.min(Math.ceil(left / waiting / BAHT) * BAHT, left);
    shares.push(share);
    left -= share;
  }
  shares.push(left);
  return left > 0 ? shares : null;
}
