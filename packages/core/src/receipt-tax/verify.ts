import { type Bill, CALC_VERSION, calculateBill } from './bill.ts';
import { MoneyError } from './money-error.ts';

const billAmounts = [
  'itemsSatang',
  'billDiscountSatang',
  'serviceChargeSatang',
  'totalSatang',
  'vatableGrossSatang',
  'exemptSatang',
  'vatSatang',
] as const;

const lineAmounts = [
  'grossSatang',
  'lineDiscountSatang',
  'billDiscountSatang',
  'serviceChargeSatang',
  'netSatang',
] as const;

/**
 * คิดบิลใหม่จากราคา จำนวน และส่วนลดในบิล แล้วคืนชื่อช่องที่ไม่ตรง ว่างคือผ่าน
 * ไม่ได้ตรวจว่าอัตรา VAT เป็นของวันที่ขาย ผู้เรียกต้องเทียบ vatRateBp กับ findVatRate เอง
 */
export function verifyBill(bill: Bill): string[] {
  if (bill.calcVersion !== CALC_VERSION) return ['calcVersion'];

  let expected: Bill;
  try {
    expected = calculateBill({
      vatRateBp: bill.vatRateBp,
      serviceChargeBp: bill.serviceChargeBp,
      discount: { type: 'amount', satang: bill.billDiscountSatang },
      lines: bill.lines.map((line) => ({
        ...line,
        discount: { type: 'amount', satang: line.lineDiscountSatang },
      })),
    });
  } catch (error) {
    if (error instanceof MoneyError) return [error.field];
    throw error;
  }

  return [
    ...billAmounts.filter((key) => bill[key] !== expected[key]),
    ...bill.lines.flatMap((line, index) =>
      lineAmounts
        .filter((key) => line[key] !== expected.lines[index]?.[key])
        .map((key) => `lines.${index}.${key}`),
    ),
  ];
}
