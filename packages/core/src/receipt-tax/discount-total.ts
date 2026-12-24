import type { Bill } from './bill.ts';
import { sum } from './integer.ts';

export type DiscountedBill = Pick<Bill, 'billDiscountSatang'> & {
  lines: readonly Pick<Bill['lines'][number], 'grossSatang' | 'lineDiscountSatang'>[];
};

export type DiscountTotals = {
  /** ราคาเต็มทั้งบิลก่อนลด */
  grossSatang: number;
  /** ส่วนลดรายการทุกบรรทัดรวมกับส่วนลดท้ายบิล */
  discountSatang: number;
};

export const discountTotals = ({ lines, billDiscountSatang }: DiscountedBill): DiscountTotals => ({
  grossSatang: sum(lines.map((line) => line.grossSatang)),
  discountSatang: sum([...lines.map((line) => line.lineDiscountSatang), billDiscountSatang]),
});
