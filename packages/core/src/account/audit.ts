import { z } from 'zod';
import { TICKET_CANCEL_REASONS } from '../restaurant/index.ts';

const id = z.guid();

/** ตัวกรองเรื่องในหน้าประวัติ คู่กับคำนำหน้าของชื่อเรื่อง เช่น `staff` ของ `staff.create` */
export const AUDIT_TOPICS = {
  money: ['order', 'held_bill', 'ticket', 'quarantine', 'shift', 'cash'],
  catalog: ['product', 'category', 'modifier_group', 'stock'],
  people: ['staff', 'register', 'device'],
  shop: ['shop', 'table'],
} as const;
export type AuditTopic = keyof typeof AUDIT_TOPICS;

const DAY_MS = 24 * 60 * 60 * 1000;
/** ช่วงวันที่ยาวสุดที่เปิดดูได้ในครั้งเดียว นับวันแรกและวันสุดท้ายด้วย */
export const MAX_AUDIT_DAYS = 92;
/** ฐานข้อมูลไม่มีปี 0 */
const FIRST_AUDIT_DAY = '2000-01-01';

export const auditQuerySchema = z
  .object({
    /** วันที่ตามเวลาของร้าน */
    from: z.iso.date('วันที่ไม่ถูกต้อง'),
    /** ไม่ใส่คือถึงล่าสุด รวมเรื่องจากเครื่องที่นาฬิกาเดินเร็ว */
    to: z.iso.date('วันที่ไม่ถูกต้อง').optional(),
    /** เรื่องที่คนนี้ทำหรืออนุมัติ */
    staffId: id.optional(),
    topic: z.enum(Object.keys(AUDIT_TOPICS) as [AuditTopic, ...AuditTopic[]]).optional(),
    /** รหัสของรายการสุดท้ายที่ได้ */
    cursor: id.optional(),
  })
  .refine(({ from }) => from >= FIRST_AUDIT_DAY, 'วันที่ไม่ถูกต้อง')
  .refine(({ from, to }) => {
    const days = ((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / DAY_MS;
    return (to === undefined || days >= 0) && days < MAX_AUDIT_DAYS;
  }, `เลือกช่วงวันที่ได้ไม่เกิน ${MAX_AUDIT_DAYS} วัน`);

const person = z.object({ id, name: z.string() }).nullable();
/** ข้อมูลของแต่ละเรื่องต่างกัน และแอปรุ่นเก่าอาจเจอเรื่องใหม่ จึงไม่กำหนดช่องข้างใน */
const details = z.record(z.string(), z.unknown()).nullable();

export const auditLogSchema = z.object({
  id,
  action: z.string(),
  actor: person,
  approver: person,
  before: details,
  after: details,
  occurredAt: z.iso.datetime(),
  receivedAt: z.iso.datetime(),
});
export const auditPageSchema = z.object({
  entries: z.array(auditLogSchema),
  /** null คือหมดแล้ว */
  nextCursor: id.nullable(),
});

const auditText = z.string().min(1).max(200);
const satang = z.int().nonnegative();
/** ส่วนที่ทุกเรื่องของบิลเปิดค้างมี ชื่อโต๊ะคือชื่อ ณ เวลาที่ยกเลิก */
const ticketCancel = {
  staffId: id,
  tableName: auditText,
  reason: z.enum(TICKET_CANCEL_REASONS),
  totalSatang: satang,
};

/**
 * เนื้อหาของงาน `audit.append` ที่เครื่องส่งเอง มีเฉพาะเรื่องที่ไม่มีเอกสาร
 * เรื่องอื่นเซิร์ฟเวอร์เขียนประวัติเอง จึงต้องไม่อยู่ในรายการนี้
 */
export const auditAppendSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('held_bill.discard'),
    staffId: id,
    itemCount: z.number().int().min(0),
    totalSatang: z.number().int().min(0),
  }),
  z.strictObject({
    action: z.literal('ticket.cancel_item'),
    ...ticketCancel,
    itemName: auditText,
    unitName: auditText,
    qtyMilli: z.int().positive(),
  }),
  z.strictObject({
    action: z.literal('ticket.cancel'),
    ...ticketCancel,
    itemCount: z.int().positive(),
  }),
]);

export type AuditQuery = z.infer<typeof auditQuerySchema>;
export type AuditLog = z.infer<typeof auditLogSchema>;
export type AuditPage = z.infer<typeof auditPageSchema>;
export type AuditAppend = z.infer<typeof auditAppendSchema>;
