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
}): PaymentAmount | null {
  const { totalSatang, payments, method, offeredSatang } = input;
  if (!Number.isSafeInteger(offeredSatang) || offeredSatang < 0) {
    throw new MoneyError('invalid_amount', 'offeredSatang');
  }
  const { remainingSatang } = paymentTotals(totalSatang, payments);
  if (offeredSatang === 0 || remainingSatang <= 0) return null;
  if (offeredSatang < remainingSatang && payments.length + 1 >= MAX_PAYMENTS) return null;
  if (method === 'cash') {
    const amountSatang = Math.min(offeredSatang, remainingSatang);
    return { method, amountSatang, tenderedSatang: offeredSatang };
  }
  if (offeredSatang > remainingSatang) return null;
  return { method, amountSatang: offeredSatang, tenderedSatang: null };
}
