import { type Bill, CALC_VERSION, type TaxTotals, taxTotals } from './bill.ts';
import { assertInteger, multiplyDivide, sum } from './integer.ts';
import { MoneyError } from './money-error.ts';

export type RefundQuantity = {
  /** ลำดับรายการในบิลเดิม เริ่มที่ 1 */
  lineNo: number;
  qtyMilli: number;
};

export type Refund = TaxTotals & {
  totalSatang: number;
  lines: (RefundQuantity & { netSatang: number })[];
};

/**
 * ยอดคืน = ยอดของจำนวนที่เหลือก่อนคืน − หลังคืน คืนกี่ครั้งก็รวมได้เท่าบิลเดิม
 * `refunded` คือทุกรายการที่เคยคืนของบิลนี้ ถ้าส่งมาไม่ครบ ยอดคืนจะผิด
 */
export function calculateRefund(
  bill: Bill,
  refunded: readonly RefundQuantity[],
  request: readonly RefundQuantity[],
): Refund {
  if (bill.calcVersion !== CALC_VERSION) {
    throw new MoneyError('unknown_calc_version', 'calcVersion');
  }
  if (request.length === 0) throw new MoneyError('no_refund_lines', 'request');

  const before = bill.lines.map((line) => line.qtyMilli);
  const take = (from: number[], items: readonly RefundQuantity[], name: string) => {
    for (const [index, { lineNo, qtyMilli }] of items.entries()) {
      const field = `${name}.${index}`;
      assertInteger(qtyMilli, 1, 'invalid_quantity', `${field}.qtyMilli`);
      const remaining = from[lineNo - 1];
      if (remaining === undefined) throw new MoneyError('unknown_line', `${field}.lineNo`);
      if (qtyMilli > remaining) {
        throw new MoneyError('refund_exceeds_remaining', `${field}.qtyMilli`);
      }
      from[lineNo - 1] = remaining - qtyMilli;
    }
  };
  take(before, refunded, 'refunded');
  if (new Set(request.map((item) => item.lineNo)).size !== request.length) {
    throw new MoneyError('duplicate_line', 'request');
  }
  const after = [...before];
  take(after, request, 'request');

  const remainingLines = (quantities: number[]) =>
    bill.lines.map((line, index) => ({
      taxCategory: line.taxCategory,
      netSatang: multiplyDivide(line.netSatang, quantities[index] ?? 0, line.qtyMilli),
    }));
  const linesBefore = remainingLines(before);
  const linesAfter = remainingLines(after);
  const taxBefore = taxTotals(linesBefore, bill.vatRateBp);
  const taxAfter = taxTotals(linesAfter, bill.vatRateBp);

  const lines = request
    .map(({ lineNo, qtyMilli }) => ({
      lineNo,
      qtyMilli,
      netSatang:
        (linesBefore[lineNo - 1]?.netSatang ?? 0) - (linesAfter[lineNo - 1]?.netSatang ?? 0),
    }))
    .sort((a, b) => a.lineNo - b.lineNo);

  return {
    totalSatang: sum(lines.map((line) => line.netSatang)),
    vatableGrossSatang: taxBefore.vatableGrossSatang - taxAfter.vatableGrossSatang,
    exemptSatang: taxBefore.exemptSatang - taxAfter.exemptSatang,
    vatSatang: taxBefore.vatSatang - taxAfter.vatSatang,
    lines,
  };
}
