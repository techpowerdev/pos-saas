import type { RefundMethod, RefundReason } from '../sync/index.ts';

/** ชื่อวิธีคืนเงินบนจอและบนใบคืนเงิน */
export const REFUND_METHOD_NAMES = {
  cash: 'คืนเงินสด',
  transfer: 'โอนคืน',
  card: 'คืนเข้าบัตร',
} as const satisfies Record<RefundMethod, string>;

export const REFUND_REASON_NAMES = {
  wrong_item: 'ทำผิดรายการ',
  changed_mind: 'ลูกค้าเปลี่ยนใจ',
  defective: 'สินค้ามีปัญหา',
  wrong_price: 'คิดเงินผิด',
} as const satisfies Record<RefundReason, string>;
