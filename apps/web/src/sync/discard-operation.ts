import type { AuditAppend } from '@pos/core';

type AuditOf<Action extends AuditAppend['action']> = Omit<
  Extract<AuditAppend, { action: Action }>,
  'action'
>;
type DiscardAudit = AuditOf<'held_bill.discard'>;

/** งานประวัติของการลบบิลที่พัก สร้างครั้งเดียวต่อการลบ ไฟล์นี้ไม่ใช้ของเบราว์เซอร์ ชุดทดสอบ image จึงเรียกได้ */
export const newDiscard = (billId: string, audit: DiscardAudit) => ({
  opId: crypto.randomUUID(),
  type: 'audit.append',
  entityId: billId,
  occurredAt: new Date().toISOString(),
  payload: { action: 'held_bill.discard' as const, ...audit },
});

/** งานประวัติของการยกเลิกรายการที่สั่งเข้าโต๊ะแล้ว รหัสงานเป็นรหัสของการยกเลิกด้วย */
export const newItemCancel = (ticketId: string, audit: AuditOf<'ticket.cancel_item'>) => ({
  opId: crypto.randomUUID(),
  type: 'audit.append',
  entityId: ticketId,
  occurredAt: new Date().toISOString(),
  payload: { action: 'ticket.cancel_item' as const, ...audit },
});

/** งานประวัติของการยกเลิกทั้งโต๊ะ */
export const newTicketCancel = (ticketId: string, audit: AuditOf<'ticket.cancel'>) => ({
  opId: crypto.randomUUID(),
  type: 'audit.append',
  entityId: ticketId,
  occurredAt: new Date().toISOString(),
  payload: { action: 'ticket.cancel' as const, ...audit },
});
