import { REFUND_METHOD_NAMES, REFUND_REASON_NAMES } from '@pos/core';

const labelOf = (labels: Readonly<Record<string, string>>, value: string) =>
  (Object.hasOwn(labels, value) && labels[value]) || 'อื่น ๆ';

export const refundReasonText = (reason: string) => labelOf(REFUND_REASON_NAMES, reason);

/** เช่น "คืนเงินสด, ลูกค้าเปลี่ยนใจ" แอปรุ่นเก่าอาจเจอค่าใหม่ */
export const refundText = ({ method, reason }: { method: string; reason: string }) =>
  `${labelOf(REFUND_METHOD_NAMES, method)}, ${refundReasonText(reason)}`;
