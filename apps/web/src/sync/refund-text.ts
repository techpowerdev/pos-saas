import type { RefundMethod, RefundReason } from '@pos/core';

const REFUND_REASON_LABELS: Record<RefundReason, string> = {
  wrong_item: 'ทำผิดรายการ',
  changed_mind: 'ลูกค้าเปลี่ยนใจ',
  defective: 'สินค้ามีปัญหา',
  wrong_price: 'คิดเงินผิด',
};
const REFUND_METHOD_LABELS: Record<RefundMethod, string> = {
  cash: 'คืนเงินสด',
  transfer: 'โอนคืน',
  card: 'คืนเข้าบัตร',
};
const labelOf = (labels: Readonly<Record<string, string>>, value: string) =>
  Object.hasOwn(labels, value) ? labels[value] : 'อื่น ๆ';

/** เช่น "คืนเงินสด, ลูกค้าเปลี่ยนใจ" แอปรุ่นเก่าอาจเจอค่าใหม่ */
export const refundText = ({ method, reason }: { method: string; reason: string }) =>
  `${labelOf(REFUND_METHOD_LABELS, method)}, ${labelOf(REFUND_REASON_LABELS, reason)}`;
