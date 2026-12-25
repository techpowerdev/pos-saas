import type { ShiftDifferenceReason } from '@pos/core';

export const REASON_LABELS: Record<ShiftDifferenceReason, string> = {
  wrong_change: 'ทอนผิด',
  unrecorded_payout: 'ลืมบันทึกเงินออก',
  miscount: 'นับผิด',
  unknown: 'ไม่ทราบสาเหตุ',
};
/** ใช้กับข้อมูลจากเซิร์ฟเวอร์ แอปรุ่นเก่าอาจเจอสาเหตุใหม่ */
export const SHIFT_REASON_NAMES: Readonly<Record<string, string>> = REASON_LABELS;

/** สาเหตุที่เงินขาดหรือเกินตอนปิดกะ `null` คือไม่ได้ระบุ */
export const shiftReasonText = (reason: string | null): string | null =>
  reason &&
  ((Object.hasOwn(SHIFT_REASON_NAMES, reason) && SHIFT_REASON_NAMES[reason]) || 'สาเหตุอื่น');
