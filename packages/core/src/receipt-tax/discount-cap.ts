import type { Bill } from './bill.ts';
import { assertInteger, FULL_RATE_BP, multiplyDivide, sum } from './integer.ts';
import { MoneyError } from './money-error.ts';

type DiscountedBill = Pick<Bill, 'billDiscountSatang'> & {
  lines: readonly Pick<Bill['lines'][number], 'grossSatang' | 'lineDiscountSatang'>[];
};

/**
 * ส่วนลดของบิลนี้เกินเพดานที่คนขายลดเองได้หรือไม่ `capBp` ใช้หน่วย 1/10000
 * ดูทั้งทีละรายการและรวมทั้งบิล จึงลดซ้อนกันเพื่อเลี่ยงเพดานไม่ได้
 */
export function exceedsDiscountCap(bill: DiscountedBill, capBp: number): boolean {
  assertInteger(capBp, 0, 'invalid_rate', 'capBp');
  if (capBp > FULL_RATE_BP) throw new MoneyError('invalid_rate', 'capBp');

  // ส่วนลดติดลบจะหักกลบส่วนลดอื่นจนดูเหมือนไม่เกินเพดาน
  assertInteger(bill.billDiscountSatang, 0, 'invalid_amount', 'billDiscountSatang');
  for (const [index, line] of bill.lines.entries()) {
    const field = `lines.${index}.lineDiscountSatang`;
    assertInteger(line.lineDiscountSatang, 0, 'invalid_amount', field);
  }

  const allowed = (satang: number) => multiplyDivide(satang, capBp, FULL_RATE_BP);
  const { lines, billDiscountSatang } = bill;
  if (lines.some((line) => line.lineDiscountSatang > allowed(line.grossSatang))) return true;

  // ลดทุกรายการเท่าเพดานพอดีแล้วผลรวมที่ปัดเศษทีละรายการอาจมากกว่าที่ปัดครั้งเดียว
  const allowedTotal = Math.max(
    allowed(sum(lines.map((line) => line.grossSatang))),
    sum(lines.map((line) => allowed(line.grossSatang))),
  );
  const discounts = [...lines.map((line) => line.lineDiscountSatang), billDiscountSatang];
  return sum(discounts) > allowedTotal;
}
