import type { AuditAppend } from '@pos/core';

type DiscardAudit = Omit<Extract<AuditAppend, { action: 'held_bill.discard' }>, 'action'>;

/** งานประวัติของการลบบิลที่พัก สร้างครั้งเดียวต่อการลบ ไฟล์นี้ไม่ใช้ของเบราว์เซอร์ ชุดทดสอบ image จึงเรียกได้ */
export const newDiscard = (billId: string, audit: DiscardAudit) => ({
  opId: crypto.randomUUID(),
  type: 'audit.append',
  entityId: billId,
  occurredAt: new Date().toISOString(),
  payload: { action: 'held_bill.discard' as const, ...audit },
});
