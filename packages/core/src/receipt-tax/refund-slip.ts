import { formatBaht } from '../platform/index.ts';
import type { OrderCreate, RefundCreate } from '../sync/index.ts';
import { type DocumentHeader, headerLines, quantityText, type ReceiptLine } from './receipt.ts';
import { REFUND_METHOD_NAMES, REFUND_REASON_NAMES } from './refund-names.ts';

/** สิ่งที่ใบคืนเงินต้องรู้จากบิลเดิม */
export type RefundedBill = {
  /** เช่น `R01A-000593` */
  documentNo: string;
  lines: readonly (Pick<
    OrderCreate['lines'][number],
    'productId' | 'name' | 'sellBy' | 'unitName' | 'trackStock'
  > & {
    lineNo: number;
    /** ชื่อตัวเลือก เช่น "หวานน้อย" */
    modifiers: readonly string[];
  })[];
};

/** ยอดทุกช่องมาจากใบคืนที่บันทึกแล้ว */
export type RefundSlipSource = DocumentHeader & {
  refund: Pick<RefundCreate, 'refundedAt' | 'method' | 'reason' | 'totalSatang' | 'lines'>;
  bill: RefundedBill;
  /** `null` คือไม่มีชื่อในเครื่องแล้ว */
  approverName: string | null;
};

/**
 * เนื้อหาใบคืนเงินตามลำดับบนกระดาษ
 * ไม่มียอด VAT และไม่เรียกว่าใบลดหนี้ เพราะยังไม่รู้ว่าต้องใช้เอกสารใด (spec D3)
 */
export function composeRefundSlip(source: RefundSlipSource): ReceiptLine[] {
  const { refund, bill, approverName } = source;
  const items = refund.lines.flatMap(({ lineNo, qtyMilli, netSatang }): ReceiptLine[] => {
    const sold = bill.lines.find((line) => line.lineNo === lineNo);
    if (!sold) throw new RangeError(`ไม่มีชื่อของรายการที่ ${lineNo}`);
    const text = `${quantityText({ ...sold, qtyMilli })} ${sold.name}`;
    const options = sold.modifiers.join(', ');
    return [
      { style: 'item', text, value: formatBaht(netSatang) },
      ...(options ? [{ style: 'detail' as const, text: options }] : []),
    ];
  });
  return [
    ...headerLines(source, { title: 'ใบคืนเงิน', at: refund.refundedAt }),
    { style: 'info', text: `อ้างบิล ${bill.documentNo}` },
    { style: 'rule' },
    ...items,
    { style: 'rule' },
    { style: 'total', text: 'รวมคืน', value: formatBaht(refund.totalSatang) },
    { style: 'amount', text: REFUND_METHOD_NAMES[refund.method] },
    { style: 'rule' },
    { style: 'info', text: `เหตุผล ${REFUND_REASON_NAMES[refund.reason]}` },
    ...(approverName ? [{ style: 'info' as const, text: `อนุมัติโดย ${approverName}` }] : []),
  ];
}
