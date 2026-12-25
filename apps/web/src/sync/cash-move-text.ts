import type { CashMoveKind, CashReason } from '@pos/core';

export const CASH_KIND_NAMES: Record<CashMoveKind, string> = {
  pay_out: 'เงินออก',
  pay_in: 'เงินเข้า',
};

export const CASH_REASON_LABELS: Record<CashReason, string> = {
  purchase: 'ซื้อของ',
  wages: 'ค่าจ้าง',
  owner_draw: 'เจ้าของเบิก',
  add_change: 'เติมเงินทอน',
  return_draw: 'คืนเงินที่เบิก',
  correction: 'แก้รายการที่ผิด',
  other: 'อื่น ๆ',
};
const REASON_NAMES: Readonly<Record<string, string>> = CASH_REASON_LABELS;

/** เช่น "เงินออก: ซื้อของ" หรือ "เงินออก: อื่น ๆ (ค่าส่งของ)" แอปรุ่นเก่าอาจเจอเหตุผลใหม่ */
export function cashMoveTitle(move: { kind: CashMoveKind; reason: string; note: string | null }) {
  const reason = Object.hasOwn(REASON_NAMES, move.reason) ? REASON_NAMES[move.reason] : 'อื่น ๆ';
  return `${CASH_KIND_NAMES[move.kind]}: ${reason}${move.note ? ` (${move.note})` : ''}`;
}

export const AFTER_COUNT_TEXT = 'บันทึกหลังเห็นผลการนับ';
