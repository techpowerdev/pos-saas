import { type Bill, CALC_VERSION, calculateBill } from './bill.ts';
import { MoneyError } from './money-error.ts';

const BILL_FIELDS = [
  'serviceChargeBp',
  'itemsSatang',
  'billDiscountSatang',
  'serviceChargeSatang',
  'totalSatang',
  'vatableGrossSatang',
  'exemptSatang',
  'vatSatang',
] as const;

const LINE_AMOUNTS = [
  'grossSatang',
  'lineDiscountSatang',
  'billDiscountSatang',
  'serviceChargeSatang',
  'netSatang',
] as const;

/**
 * คิดบิลใหม่จากราคา จำนวน และส่วนลดในบิล แล้วคืนชื่อช่องที่ไม่ตรง ว่างคือผ่าน
 * ผู้เรียกต้องตรวจโครงข้อมูลก่อน และเทียบ vatRateBp กับ findVatRate เอง
 * จับการแก้ราคาหรืออัตราที่ปัดแล้วทุกยอดยังเท่าเดิมไม่ได้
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
    ...BILL_FIELDS.filter((key) => bill[key] !== expected[key]),
    ...bill.lines.flatMap((line, index) =>
      LINE_AMOUNTS.filter((key) => line[key] !== expected.lines[index]?.[key]).map(
        (key) => `lines.${index}.${key}`,
      ),
    ),
  ];
}
