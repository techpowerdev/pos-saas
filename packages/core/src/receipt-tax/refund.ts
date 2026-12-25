import {
  type Bill,
  type BillLine,
  CALC_VERSION,
  type TaxTotals,
  taxTotals,
  vatInGross,
} from './bill.ts';
import { assertInteger, multiplyDivide, sum } from './integer.ts';
import { MoneyError } from './money-error.ts';

export type RefundQuantity = {
  /** ลำดับรายการในบิลเดิม เริ่มที่ 1 */
  lineNo: number;
  qtyMilli: number;
};
export type RefundLine = RefundQuantity & { netSatang: number };

/** สิ่งที่ต้องใช้จากบิลเดิม รายการเรียงตามลำดับในบิล */
export type RefundableBill = Pick<Bill, 'calcVersion'> & {
  lines: readonly Pick<BillLine, 'qtyMilli' | 'netSatang'>[];
};

export type Refund = {
  /** `void` คือใบเดียวที่คืนครบทั้งบิล */
  kind: 'void' | 'refund';
  totalSatang: number;
  lines: RefundLine[];
};

/**
 * เงินคืนต่อรายการ = สุทธิของรายการ − เงินที่คืนไปแล้วจริง − สุทธิของจำนวนที่เหลือหลังคืน (ADR D3-01)
 * คืนกี่ครั้งก็รวมได้เท่าบิลเดิม `refunded` คือทุกอย่างที่ผู้เรียกรู้ว่าคืนไปแล้ว
 */
export function calculateRefund(
  bill: RefundableBill,
  refunded: readonly RefundLine[],
  request: readonly RefundQuantity[],
): Refund {
  if (bill.calcVersion !== CALC_VERSION) {
    throw new MoneyError('unknown_calc_version', 'calcVersion');
  }
  if (request.length === 0) throw new MoneyError('no_refund_lines', 'request');
  if (new Set(request.map((item) => item.lineNo)).size !== request.length) {
    throw new MoneyError('duplicate_line', 'request');
  }

  const left = bill.lines.map(({ qtyMilli, netSatang }) => ({ qtyMilli, netSatang }));
  const take = ({ lineNo, qtyMilli }: RefundQuantity, field: string) => {
    assertInteger(qtyMilli, 1, 'invalid_quantity', `${field}.qtyMilli`);
    const line = left[lineNo - 1];
    const sold = bill.lines[lineNo - 1];
    if (!line || !sold) throw new MoneyError('unknown_line', `${field}.lineNo`);
    if (qtyMilli > line.qtyMilli) {
      throw new MoneyError('refund_exceeds_remaining', `${field}.qtyMilli`);
    }
    line.qtyMilli -= qtyMilli;
    return { line, sold };
  };
  for (const [index, item] of refunded.entries()) {
    const field = `refunded.${index}`;
    assertInteger(item.netSatang, 0, 'invalid_amount', `${field}.netSatang`);
    take(item, field).line.netSatang -= item.netSatang;
  }
  const lines = request
    .map(({ lineNo, qtyMilli }, index) => {
      const { line, sold } = take({ lineNo, qtyMilli }, `request.${index}`);
      const keptSatang = multiplyDivide(sold.netSatang, line.qtyMilli, sold.qtyMilli);
      // ใบก่อนหน้าที่คิดโดยไม่รู้กันอาจคืนเศษไปเกิน
      return { lineNo, qtyMilli, netSatang: Math.max(0, line.netSatang - keptSatang) };
    })
    .sort((a, b) => a.lineNo - b.lineNo);

  const isWholeBill = refunded.length === 0 && left.every(({ qtyMilli }) => qtyMilli === 0);
  return {
    kind: isWholeBill ? 'void' : 'refund',
    totalSatang: sum(lines.map(({ netSatang }) => netSatang)),
    lines,
  };
}

/**
 * VAT ของใบคืน = VAT ที่คืนสะสมหลังรวมใบนี้ − VAT ที่คืนไปแล้ว รวมกันจึงเท่าบิลเดิมไม่ว่าใบไหนมาก่อน
 * `refunded` ต้องเป็นผลรวมของทุกใบที่รับแล้ว จึงคิดได้ที่เซิร์ฟเวอร์เท่านั้น (ADR D3-01)
 */
export function refundTax(
  bill: Pick<Bill, 'vatRateBp' | 'vatableGrossSatang' | 'vatSatang'>,
  refunded: Pick<TaxTotals, 'vatableGrossSatang' | 'vatSatang'>,
  lines: readonly Pick<BillLine, 'netSatang' | 'taxCategory'>[],
): TaxTotals {
  const { vatableGrossSatang, exemptSatang } = taxTotals(lines, bill.vatRateBp);
  const leftSatang = bill.vatableGrossSatang - refunded.vatableGrossSatang - vatableGrossSatang;
  return {
    vatableGrossSatang,
    exemptSatang,
    vatSatang: bill.vatSatang - vatInGross(leftSatang, bill.vatRateBp) - refunded.vatSatang,
  };
}
