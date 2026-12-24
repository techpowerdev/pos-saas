import { z } from 'zod';
import { pinSchema } from './pin.ts';
import { discountCapSchema } from './shop-settings.ts';

const id = z.guid();
/** ไม่รับอักขระควบคุมและครึ่งตัวของอีโมจิ เพราะฐานข้อมูลเก็บบางตัวไม่ได้และใบเสร็จพิมพ์ไม่ได้ */
const line = (max: number, empty: string, tooLong: string) =>
  z
    .string()
    .trim()
    .min(1, empty)
    .max(max, tooLong)
    .regex(/^[^\p{Cc}\p{Cs}]*$/u, 'มีอักขระที่ใช้ไม่ได้');
const name = line(120, 'กรุณาใส่ชื่อ', 'ชื่อยาวเกินไป');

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

/** ร้านนั่งโต๊ะยังไม่เปิดให้สมัคร */
export const businessTypes = ['cafe', 'retail', 'service', 'other'] as const;

export const vatSchema = z.discriminatedUnion('registered', [
  z.object({ registered: z.literal(false) }),
  z.object({
    registered: z.literal(true),
    legalName: line(200, 'กรุณาใส่ชื่อผู้เสียภาษี', 'ชื่อยาวเกินไป'),
    taxId: z.string().trim().refine(isThaiTaxId, 'เลขประจำตัวผู้เสียภาษีไม่ถูกต้อง'),
    address: line(500, 'กรุณาใส่ที่อยู่', 'ที่อยู่ยาวเกินไป'),
  }),
]);

export const createShopSchema = z.object({
  name,
  businessType: z.enum(businessTypes),
  vat: vatSchema,
  ownerName: name,
  pin: pinSchema('owner'),
});

export const ownerPinSchema = z.object({ staffId: id, pin: z.string().regex(/^[0-9]{6}$/) });

export const enrollmentCodeRequestSchema = z.object({ registerId: id });
export const enrollmentCodeSchema = z.object({
  code: z.string().regex(/^[0-9]{8}$/),
  expiresAt: z.iso.datetime(),
});

const deviceLabel = line(60, 'กรุณาใส่ชื่อเครื่อง', 'ชื่อเครื่องยาวเกินไป');
export const enrollSchema = z.union([
  z.strictObject({
    code: z.string().regex(/^[0-9]{8}$/, 'ใส่ตัวเลข 8 หลัก'),
    label: deviceLabel,
  }),
  z.strictObject({ registerId: id, label: deviceLabel }),
]);
export const enrolledSchema = z.object({ shopId: id, branchId: id, registerId: id, deviceId: id });

export const createRegisterSchema = z.object({ name });
export const registerSchema = z.object({
  id,
  code: z.string(),
  name: z.string(),
  device: z
    .object({
      id,
      label: z.string(),
      enrolledAt: z.iso.datetime(),
      lastSeenAt: z.iso.datetime().nullable(),
      pendingOps: z.number().int(),
    })
    .nullable(),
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
    })
    .nullable(),
});

export type CreateShop = z.infer<typeof createShopSchema>;
export type DeviceProfile = z.infer<typeof deviceProfileSchema>;
export type Enrolled = z.infer<typeof enrolledSchema>;
export type Me = z.infer<typeof meSchema>;
export type Register = z.infer<typeof registerSchema>;
export type ListedStaff = z.infer<typeof listedStaffSchema>;
export type Staff = z.infer<typeof staffSchema>;
