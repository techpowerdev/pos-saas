import { z } from 'zod';
import { textLine } from '../platform/index.ts';
import { idCardNameSchema } from './id-card-name.ts';
import { pinSchema } from './pin.ts';
import { BUSINESS_TYPES, discountCapSchema } from './shop-settings.ts';

const id = z.guid();
const name = textLine(120, 'กรุณาใส่ชื่อ', 'ชื่อยาวเกินไป');

/** รับเบอร์มือถือไทยที่พิมพ์แบบใดก็ได้ แล้วคืนเป็น +66 */
export const thaiMobileSchema = z
  .string()
  .transform((text) => text.replace(/[\s().-]/g, '').replace(/^(?:\+66|0066|66)/, '0'))
  .pipe(z.string().regex(/^0[689][0-9]{8}$/, 'ใส่เบอร์มือถือ 10 หลัก'))
  .transform((phone) => `+66${phone.slice(1)}`);

/** หลักสุดท้ายคำนวณจาก 12 หลักแรก จึงจับเลขที่พิมพ์ผิดได้ */
export function isThaiTaxId(text: string): boolean {
  if (!/^[0-9]{13}$/.test(text)) return false;
  const digits = Array.from(text, Number);
  const sum = digits.slice(0, 12).reduce((total, digit, index) => total + digit * (13 - index), 0);
  return digits[12] === (11 - (sum % 11)) % 10;
}

export const otpRequestSchema = z.object({ phone: thaiMobileSchema });
export const otpChallengeSchema = z.object({ challengeId: id });
export const otpVerifySchema = z.object({
  challengeId: id,
  code: z.string().regex(/^[0-9]{6}$/, 'ใส่ตัวเลข 6 หลัก'),
});

/** เบอร์ที่แสดงและเก็บในประวัติได้ */
export const phoneEnd = (phone: string) => phone.slice(-4);
/** `phone_changed` คือเบอร์นี้เพิ่งถูกเปลี่ยนออกจากร้าน และยังเอากลับได้ */
export const signInResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ok') }),
  z.object({
    status: z.literal('phone_changed'),
    changedAt: z.iso.datetime(),
    restorableUntil: z.iso.datetime(),
    newPhoneEnd: z.string(),
  }),
]);
export const ownerPhoneSchema = z.object({
  phoneEnd: z.string(),
  /** `null` คือไม่เคยเปลี่ยน */
  changedAt: z.iso.datetime().nullable(),
  /** `null` คือเปลี่ยนได้เลย */
  changeableAt: z.iso.datetime().nullable(),
});
/** รหัสจากเบอร์ปัจจุบัน และเบอร์ที่จะเปลี่ยนไป */
export const newPhoneCodeSchema = otpVerifySchema.extend({ phone: thaiMobileSchema });
/** รหัสจากเบอร์ใหม่ พร้อมเลขอ้างอิงของรหัสเบอร์ปัจจุบันที่ยืนยันแล้ว */
export const changePhoneSchema = otpVerifySchema.extend({ currentChallengeId: id });

/** รับเลขที่มีขีดหรือเว้นวรรค */
export const taxIdSchema = z
  .string()
  .transform((text) => text.replace(/[\s-]/g, ''))
  .refine(isThaiTaxId, 'เลขประจำตัวผู้เสียภาษีไม่ถูกต้อง');

const registeredVat = z.object({
  registered: z.literal(true),
  legalName: textLine(200, 'กรุณาใส่ชื่อผู้เสียภาษี', 'ชื่อยาวเกินไป'),
  taxId: taxIdSchema,
  address: textLine(500, 'กรุณาใส่ที่อยู่', 'ที่อยู่ยาวเกินไป'),
});
export const vatSchema = z.discriminatedUnion('registered', [
  z.object({ registered: z.literal(false), taxId: taxIdSchema.optional() }),
  registeredVat,
]);

export const createShopSchema = z.object({
  name,
  businessType: z.enum(BUSINESS_TYPES),
  vat: vatSchema,
  ownerName: name,
  /** ใช้เทียบกับบัตรประชาชนเมื่อต้องกู้ร้าน */
  idCardName: idCardNameSchema,
  pin: pinSchema('owner'),
  /** ฉบับของข้อตกลงที่ผู้สมัครเห็นและยอมรับ ไม่มีเฉพาะตอนที่ยังไม่ประกาศ */
  legalEdition: z.number().int().positive().optional(),
});

/** ร้านที่เพิ่งสร้าง */
export const createdShopSchema = z.object({ id, name: z.string() });
export const shopNameSchema = z.object({ name: z.string(), vatRegistered: z.boolean() });
export const updateShopNameSchema = z.strictObject({ name });

const taxDetails = z.object({
  vatRegistered: z.boolean(),
  legalName: z.string().nullable(),
  /** `null` คือยังไม่ใส่ มีได้เฉพาะร้านที่ไม่จด VAT */
  taxId: z.string().nullable(),
  address: z.string().nullable(),
});
const calendarDay = z.iso.date('เลือกวันที่');
export const taxProfileSchema = taxDetails.extend({
  /** สถานะ VAT ที่ตั้งไว้ล่วงหน้า `null` คือไม่มี */
  scheduled: taxDetails
    .extend({ effectiveFrom: calendarDay, savedAt: z.iso.datetime() })
    .nullable(),
  /** ช่วงวันที่เลือกเริ่มสถานะใหม่ได้ ตามเวลาของร้าน */
  firstDate: calendarDay,
  lastDate: calendarDay,
});
/** สถานะ VAT ใหม่และวันที่เริ่มใช้ ใช้ทั้งตั้งใหม่และแก้ที่ตั้งไว้ */
export const vatChangeSchema = z.strictObject({
  effectiveFrom: calendarDay,
  vat: z.discriminatedUnion('registered', [
    z.strictObject({ registered: z.literal(false) }),
    registeredVat.strict(),
  ]),
});
/** วันที่ของรายการที่จะยกเลิก */
export const cancelVatChangeSchema = z.strictObject({ effectiveFrom: calendarDay });
/** ใช้เฉพาะร้านที่ไม่จด VAT ส่ง `null` คือเอาเลขออก */
export const updateTaxProfileSchema = z.strictObject({ taxId: taxIdSchema.nullable() });
/** ใช้เฉพาะร้านที่จด VAT ส่งเฉพาะช่องที่แก้ จึงไม่ทับช่องที่อีกเครื่องเพิ่งแก้ */
export const updateVatDetailsSchema = registeredVat
  .omit({ registered: true })
  .partial()
  .strict()
  .refine((change) => Object.keys(change).length > 0, 'ไม่มีข้อมูลที่แก้');

export const ownerPinSchema = z.object({ staffId: id, pin: z.string().regex(/^[0-9]{6}$/) });

export const enrollmentCodeRequestSchema = z.object({ registerId: id });
export const enrollmentCodeSchema = z.object({
  code: z.string().regex(/^[0-9]{8}$/),
  expiresAt: z.iso.datetime(),
});

const deviceLabel = textLine(60, 'กรุณาใส่ชื่อเครื่อง', 'ชื่อเครื่องยาวเกินไป');
export const enrollSchema = z.union([
  z.strictObject({
    code: z.string().regex(/^[0-9]{8}$/, 'ใส่ตัวเลข 8 หลัก'),
    label: deviceLabel,
  }),
  z.strictObject({ registerId: id, label: deviceLabel }),
]);
export const enrolledSchema = z.object({ shopId: id, branchId: id, registerId: id, deviceId: id });

export const createRegisterSchema = z.object({ name });
export const updateRegisterSchema = z.strictObject({ takesPayment: z.boolean() });
export const registerSchema = z.object({
  id,
  code: z.string(),
  name: z.string(),
  /** เท็จคือรับออเดอร์อย่างเดียว */
  takesPayment: z.boolean().default(true),
  device: z
    .object({
      id,
      label: z.string(),
      enrolledAt: z.iso.datetime(),
      lastSeenAt: z.iso.datetime().nullable(),
      pendingOps: z.number().int(),
    })
    .nullable(),
  /** เครื่องที่ถูกถอดแล้วและยังไม่ยืนยันว่าส่งบิลครบ ล่าสุดอยู่ก่อน */
  previousDevices: z
    .array(
      z.object({
        id,
        label: z.string(),
        lastSeenAt: z.iso.datetime().nullable(),
        pendingOps: z.number().int(),
        /** หลังเวลานี้เซิร์ฟเวอร์ไม่รับบิลค้าง */
        acceptedUntil: z.iso.datetime(),
      }),
    )
    .default([]),
});
export const registerListSchema = z.object({ registers: z.array(registerSchema) });

const role = z.enum(['owner', 'cashier']);
export const staffSchema = z.object({ id, name: z.string(), role });
/** คนที่เลิกใช้แล้วมีเฉพาะเมื่อขอด้วย `include_archived=true` */
export const listedStaffSchema = staffSchema.extend({ archived: z.boolean().default(false) });
export const staffListSchema = z.object({ staff: z.array(listedStaffSchema) });
export const staffQuerySchema = z.object({ includeArchived: z.literal('true').optional() });
export const createStaffSchema = z.object({ name, pin: pinSchema('cashier') });
/** ความยาว PIN ขึ้นกับบทบาท เซิร์ฟเวอร์จึงตรวจซ้ำหลังรู้ว่าเป็นใคร */
export const updateStaffSchema = z
  .strictObject({
    name: name.optional(),
    pin: z.union([pinSchema('owner'), pinSchema('cashier')]).optional(),
    archived: z.literal(true).optional(),
  })
  .refine((change) => Object.keys(change).length > 0, 'ไม่มีอะไรให้แก้');

/** ข้อมูลที่เครื่องต้องเก็บไว้ใช้ตอนไม่มีเน็ต */
export const deviceProfileSchema = z.object({
  shop: z.object({
    id,
    name: z.string(),
    businessType: z.string(),
    discountCapBp: discountCapSchema,
  }),
  register: z.object({ id, branchId: id, code: z.string(), name: z.string() }),
  device: z.object({ id, label: z.string() }),
  staff: z.array(staffSchema.extend({ pinHash: z.string() })),
});

export const meSchema = z.object({
  device: z
    .object({
      status: z.enum(['active', 'revoked']),
      shopId: id,
      deviceId: id,
      registerId: id,
    })
    .nullable(),
  owner: z
    .object({
      method: z.enum(['otp', 'pin']),
      expiresAt: z.iso.datetime(),
      shop: z.object({ id, name: z.string() }).nullable(),
      /** เปิดหน้าทีมงานได้ ถ้ายืนยันไว้นานแล้วต้องยืนยันด้วย SMS ใหม่ก่อน เซิร์ฟเวอร์รุ่นเก่าไม่ส่งช่องนี้ */
      operator: z.boolean().default(false),
    })
    .nullable(),
});

export type CreateShop = z.infer<typeof createShopSchema>;
export type DeviceProfile = z.infer<typeof deviceProfileSchema>;
export type Enrolled = z.infer<typeof enrolledSchema>;
export type Me = z.infer<typeof meSchema>;
export type NewPhoneCode = z.infer<typeof newPhoneCodeSchema>;
export type ChangePhone = z.infer<typeof changePhoneSchema>;
export type OwnerPhone = z.infer<typeof ownerPhoneSchema>;
export type SignInResult = z.infer<typeof signInResultSchema>;
export type Register = z.infer<typeof registerSchema>;
export type ListedStaff = z.infer<typeof listedStaffSchema>;
export type ShopName = z.infer<typeof shopNameSchema>;
export type ShopTaxProfile = z.infer<typeof taxProfileSchema>;
export type VatChange = z.infer<typeof vatChangeSchema>;
export type VatDetailsUpdate = z.infer<typeof updateVatDetailsSchema>;
export type Staff = z.infer<typeof staffSchema>;
