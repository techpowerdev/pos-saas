import { z } from 'zod';
import { textLine } from '../platform/index.ts';
import { otpVerifySchema, thaiMobileSchema } from './contract.ts';
import { pinSchema } from './pin.ts';

const id = z.guid();
const moment = z.iso.datetime();
const reason = textLine(500, 'กรุณาใส่เหตุผล', 'ข้อความยาวเกินไป');

/**
 * review = รอทีมงานตรวจ, checked = ตรวจผ่านแต่ยังไม่อนุมัติ, objected = มีคนคัดค้านและรอตัดสิน
 * waiting = อนุมัติแล้วและกำลังรอครบกำหนด, ready = รับร้านคืนได้
 */
const status = z.enum(['review', 'checked', 'objected', 'waiting', 'ready']);

export const recoveryPhoneSchema = z.strictObject({ phone: thaiMobileSchema });
export const openRecoverySchema = z.strictObject(otpVerifySchema.shape);
/** บนเครื่องขายส่งรหัสของเบอร์ใหม่มาด้วย ที่อื่นใช้เบอร์ที่เข้าใช้อยู่ */
export const completeRecoverySchema = z.strictObject({
  pin: pinSchema('owner'),
  proof: openRecoverySchema.optional(),
});

/** เวลาที่เปิดคำขอ ใช้เลือกเครื่องที่เจ้าของควรตรวจ */
export const recoveryCompletedSchema = z.object({ openedAt: moment });

/** สิ่งที่คนในร้านเห็น */
export const recoveryNoticeSchema = z.object({
  id,
  newPhoneEnd: z.string(),
  openedAt: moment,
  status,
  /** `null` คือยังไม่อนุมัติ */
  effectiveAt: moment.nullable(),
  /** คัดค้านได้ครั้งเดียวต่อคำขอ */
  canObject: z.boolean(),
});
export const recoveryStatusSchema = z.object({
  /** คำขอที่เปิดจากเครื่องนี้ หรือที่จะย้ายร้านมาเบอร์ที่เข้าใช้อยู่ */
  mine: recoveryNoticeSchema
    .omit({ canObject: true })
    .extend({
      status: z.enum([...status.options, 'rejected']),
      /** เลขที่ต้องอ่านให้ทีมงานฟัง มีเฉพาะบนเครื่องที่เปิดคำขอ */
      code: z.string().nullable(),
      canComplete: z.boolean(),
      /** ถ้าไม่รับร้านก่อนเวลานี้ คำขอหมดอายุ */
      expiresAt: moment,
    })
    .nullable(),
  /** คำขอของคนอื่นที่จะย้ายร้านนี้ไปเบอร์ใหม่ */
  notices: z.array(recoveryNoticeSchema),
});

export const operatorRecoverySchema = z.object({
  id,
  shop: z.object({ id, name: z.string() }).nullable(),
  /** ใช้โทรหาผู้ขอ */
  newPhone: z.string(),
  hasDevice: z.boolean(),
  openedAt: moment,
  status,
  effectiveAt: moment.nullable(),
  objectedAt: moment.nullable(),
});
export const operatorRecoveriesSchema = z.object({ recoveries: z.array(operatorRecoverySchema) });
export const operatorRecoveryDetailSchema = operatorRecoverySchema.extend({
  /** ผู้ขอผ่านการตรวจแล้ว แยกจากสถานะ เพราะมีคนคัดค้านก่อนตรวจได้ */
  isChecked: z.boolean(),
  attemptsLeft: z.number().int(),
  device: z
    .object({ label: z.string(), enrolledAt: moment, revokedAt: moment.nullable() })
    .nullable(),
  /** เบอร์ปัจจุบันของร้าน มีเฉพาะเมื่อต้องติดต่อผู้คัดค้าน */
  currentPhone: z.string().nullable(),
  /** ตัดสินว่าผู้คัดค้านไม่มาตรวจได้ตั้งแต่เวลานี้ */
  absentFrom: moment.nullable(),
  phoneChanges: z.array(
    z.object({ oldPhoneEnd: z.string(), newPhoneEnd: z.string(), changedAt: moment }),
  ),
  linkReason: z.string().nullable(),
  evidence: z.array(z.string()),
});

/** เครื่องหายด้วย ทีมงานจึงบอกว่าเป็นร้านไหน และเชื่อเพราะอะไร */
export const linkRecoverySchema = z.strictObject({
  shopId: id,
  reason,
  evidence: z.array(reason).min(2, 'ใส่หลักฐานเสริมอย่างน้อยสองอย่าง').max(10),
});

const seen = {
  /** ทำท่าที่ขอแล้ว และหน้าตรงกับบัตรที่ยังไม่หมดอายุ */
  live: z.literal(true, 'ต้องขอให้ทำท่าตามขั้นตอนก่อน'),
  faceMatches: z.literal(true, 'หน้าต้องตรงกับบัตร'),
  name: textLine(200, 'กรุณาใส่ชื่อบนบัตร', 'ชื่อยาวเกินไป'),
};
export const checkRecoverySchema = z.strictObject({
  code: z
    .string()
    .transform((text) => text.replace(/\s/g, ''))
    .pipe(z.string().regex(/^[0-9]{8}$/, 'ใส่ตัวเลข 8 หลัก')),
  ...seen,
});
/** rejected = ผู้คัดค้านเป็นเจ้าของ คำขอจึงจบ */
export const settledRecoverySchema = z.object({ status: z.enum(['rejected', 'continued']) });
export const rejectRecoverySchema = z.strictObject({ reason });

/** passed = ผู้คัดค้านผ่านการเทียบหน้ากับบัตร ระบบเทียบชื่อแล้วตัดสินเอง */
export const settleObjectionSchema = z.discriminatedUnion('result', [
  z.strictObject({ ...otpVerifySchema.shape, result: z.literal('passed'), ...seen }),
  z.strictObject({ ...otpVerifySchema.shape, result: z.enum(['failed', 'absent']), reason }),
]);

export type RecoveryNotice = z.infer<typeof recoveryNoticeSchema>;
export type RecoveryStatus = z.infer<typeof recoveryStatusSchema>;
export type OperatorRecovery = z.infer<typeof operatorRecoverySchema>;
export type OperatorRecoveryDetail = z.infer<typeof operatorRecoveryDetailSchema>;
export type LinkRecovery = z.infer<typeof linkRecoverySchema>;
export type CheckRecovery = z.infer<typeof checkRecoverySchema>;
export type OpenRecovery = z.infer<typeof openRecoverySchema>;
export type CompleteRecovery = z.infer<typeof completeRecoverySchema>;
export type SettleObjection = z.infer<typeof settleObjectionSchema>;
