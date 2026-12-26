import { z } from 'zod';
import type { SyncErrorCode } from './push.ts';

const id = z.uuid();
const time = z.iso.datetime({ offset: true });
const count = z.int().nonnegative();

/**
 * เรื่องที่เจ้าของตัดสินใจรับเองได้ เรียงตามลำดับที่เซิร์ฟเวอร์ตรวจ
 * รับเรื่องหนึ่งคือข้ามเรื่องนั้นและเรื่องก่อนหน้า เรื่องที่ตรวจทีหลังต้องให้เจ้าของเห็นก่อน
 */
const ACCEPTABLE_CODES: readonly SyncErrorCode[] = [
  'device_revoked',
  'wrong_document_no',
  'wrong_time',
  'vat_rate_mismatch',
  'approval_required',
  'ticket_already_paid',
];

/** เรื่องที่ข้ามเมื่อเจ้าของรับงานที่ติดเรื่องนี้ ว่างคือรับเองไม่ได้ */
export const waivedCodes = (errorCode: string): readonly SyncErrorCode[] =>
  ACCEPTABLE_CODES.slice(0, (ACCEPTABLE_CODES as readonly string[]).indexOf(errorCode) + 1);

/** รหัสเป็นข้อความใดก็ได้ แอปรุ่นเก่าต้องเปิดรายการได้แม้มีสาเหตุหรือชนิดงานใหม่ */
export const quarantinedItemSchema = z.object({
  id,
  /** ชนิดงาน เช่น `order.create` */
  type: z.string(),
  errorCode: z.string(),
  /** ตำแหน่งที่ผิด ใช้ตอนขอความช่วยเหลือ */
  errorDetail: z.string().nullable(),
  deviceLabel: z.string(),
  registerName: z.string(),
  /** เวลาตามนาฬิกาของเครื่อง */
  occurredAt: time.nullable(),
  receivedAt: time,
  // เนื้อหางานอาจผิดรูปแบบ ช่องต่อไปนี้จึงว่างได้
  staffName: z.string().nullable(),
  receiptNo: z.string().nullable(),
  /** มีเฉพาะบิลและใบคืนเงิน */
  totalSatang: z.int().nonnegative().nullable(),
});
export type QuarantinedItem = z.infer<typeof quarantinedItemSchema>;

const totals = {
  billCount: count,
  /** งานอื่นที่ไม่ใช่บิล เช่น เปิดกะ */
  otherCount: count,
  /** ยอดของบิลที่ยังไม่นับเป็นยอดขาย */
  totalSatang: count,
};

export const quarantineQuerySchema = z.object({
  /** ดูเฉพาะงานค้างของเครื่องที่ถูกถอดเครื่องนี้ ไม่ใส่คือทุกเรื่องยกเว้นงานกลุ่มนั้น */
  deviceId: id.optional(),
  /** รหัสของรายการสุดท้ายที่ได้ */
  cursor: id.optional(),
});
export type QuarantineQuery = z.infer<typeof quarantineQuerySchema>;

export const quarantinePageSchema = z.object({
  /** ทุกงานของร้านที่ยังไม่จบ */
  ...totals,
  /** งานที่กักเพราะเครื่องถูกถอด แยกตามเครื่อง */
  revokedDevices: z.array(
    z.object({
      deviceId: id,
      label: z.string(),
      ...totals,
      /** งานล่าสุดที่นับในยอดนี้ */
      lastId: id,
    }),
  ),
  items: z.array(quarantinedItemSchema),
  /** null คือหมดแล้ว */
  nextCursor: id.nullable(),
});
export type QuarantinePage = z.infer<typeof quarantinePageSchema>;

export const quarantineDetailSchema = z.object({
  item: quarantinedItemSchema,
  /** เนื้อหาเต็มตามที่เครื่องส่งมา */
  payload: z.unknown(),
  /** เวลาขายหรือเวลาคืนของใบที่ใช้เลขเดียวกันไปแล้ว */
  existingSoldAt: time.nullable(),
});
export type QuarantineDetail = z.infer<typeof quarantineDetailSchema>;

export const DISMISS_REASONS = ['sold_again', 'not_sold', 'other'] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];

export const resolveQuarantineSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('retry') }),
  /** `errorCode` คือสาเหตุที่เจ้าของเห็นตอนกด */
  z.strictObject({ action: z.literal('accept'), errorCode: z.string() }),
  z
    .strictObject({
      action: z.literal('dismiss'),
      reason: z.enum(DISMISS_REASONS),
      note: z
        .string()
        .trim()
        .max(200)
        // ฐานข้อมูลเก็บอักขระสองแบบนี้ไม่ได้
        .refine((text) => !text.includes('\0') && !/\p{Surrogate}/u.test(text), 'มีอักขระที่ใช้ไม่ได้')
        .default(''),
    })
    .refine(({ reason, note }) => reason !== 'other' || note !== '', 'กรุณาบอกเหตุผล'),
]);
export type ResolveQuarantine = z.input<typeof resolveQuarantineSchema>;

export const quarantineResultSchema = z.object({
  status: z.enum(['applied', 'quarantined', 'dismissed']),
  /** งานที่ยังไม่ผ่าน พร้อมสาเหตุล่าสุด รหัสอาจเปลี่ยนจากเดิม */
  item: quarantinedItemSchema.nullable(),
  /** งานอื่นที่รองานนี้อยู่และผ่านตาม */
  released: count,
});
export type QuarantineResult = z.infer<typeof quarantineResultSchema>;

export const acceptRevokedSchema = z.strictObject({ deviceId: id, lastId: id });
export type AcceptRevoked = z.infer<typeof acceptRevokedSchema>;

export const acceptRevokedResultSchema = z.object({
  accepted: count,
  /** รับแล้วติดเรื่องอื่น อยู่ในรายการปกติพร้อมสาเหตุใหม่ */
  failed: count,
  /** ยังไม่ได้ทำเพราะหมดเวลา ให้ส่งคำขอเดิมอีกครั้ง */
  remaining: count,
  released: count,
});
export type AcceptRevokedResult = z.infer<typeof acceptRevokedResultSchema>;
