import { z } from 'zod';
import { textLine } from '../platform/index.ts';

/** ระยะที่ร้านเลือกจ่ายได้ หน่วยเป็นเดือน */
export const MEMBERSHIP_PLAN_MONTHS = { month: 1, year: 12 } as const;
export const membershipPlanSchema = z.enum(['month', 'year']);
export type MembershipPlan = z.infer<typeof membershipPlanSchema>;

/** เริ่มเตือนเจ้าของก่อนวันสุดท้ายที่จ่ายไว้กี่วัน */
export const MEMBERSHIP_WARNING_DAYS = 7;

/** ระยะเวลาของการต่ออายุหนึ่งครั้ง วันใช้กับช่วงที่ทีมงานให้ฟรี */
export type MembershipLength = { months: number } | { days: number };

export type Entitlement = {
  /** วันสุดท้ายที่จ่ายไว้ แบบ YYYY-MM-DD ใช้ได้ทั้งวัน */
  paidUntil: string;
  graceDays: number;
};

export type MembershipState = {
  /** `grace` คือยังขายได้ และ `blocked` คือเปิดบิลใหม่ไม่ได้ */
  status: 'active' | 'grace' | 'blocked';
  /** จำนวนวันจนถึงวันสุดท้ายที่จ่ายไว้ ติดลบคือเลยมาแล้ว */
  daysLeft: number;
  /** วันสุดท้ายที่เปิดบิลใหม่ได้ */
  lastSaleDate: string;
};

const DAY_MS = 86_400_000;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

/** วันที่แบบ YYYY-MM-DD ที่ห่างออกไปตามปฏิทิน */
export const addDays = (date: string, days: number): string =>
  new Date((dayNumber(date) + days) * DAY_MS).toISOString().slice(0, 10);

/** `today` คือวันที่ขายของร้าน จาก `businessDate` */
export function membershipState(
  { paidUntil, graceDays }: Entitlement,
  today: string,
): MembershipState {
  const daysLeft = dayNumber(paidUntil) - dayNumber(today);
  let status: MembershipState['status'] = 'active';
  if (daysLeft < -graceDays) status = 'blocked';
  else if (daysLeft < 0) status = 'grace';
  return { status, daysLeft, lastSaleDate: addDays(paidUntil, graceDays) };
}

/** วันสุดท้ายของช่วงที่เริ่มวัน `from` เดือนปลายทางไม่มีวันเดียวกันให้จบสิ้นเดือนนั้น */
function lastDay(from: string, length: MembershipLength): string {
  if ('days' in length) return addDays(from, length.days - 1);
  const [year = 0, month = 0, day = 0] = from.split('-').map(Number);
  const lastOfMonth = new Date(Date.UTC(year, month + length.months, 0));
  const end = Math.min(day - 1, lastOfMonth.getUTCDate());
  // วันที่ 0 คือวันสุดท้ายของเดือนก่อนหน้า
  return new Date(Date.UTC(year, month - 1 + length.months, end)).toISOString().slice(0, 10);
}

/**
 * ช่วงที่ได้จากการต่ออายุ ต่อจากวันเดิมถ้ายังขายได้อยู่ในวันที่จ่าย
 * ถ้าหยุดขายไปแล้วหรือยังไม่เคยมีสิทธิ์ ให้เริ่มวันที่จ่าย
 */
export function membershipPeriod(input: {
  entitlement: Entitlement | null;
  paidOn: string;
  length: MembershipLength;
}): { from: string; to: string } {
  const { entitlement, paidOn, length } = input;
  const continues = entitlement && membershipState(entitlement, paidOn).status !== 'blocked';
  const from = continues ? addDays(entitlement.paidUntil, 1) : paidOn;
  return { from, to: lastDay(from, length) };
}

/** เบอร์มือถือ เลขประจำตัว 13 หลัก หรือ e-Wallet 15 หลัก */
export const promptpayIdSchema = z.string().regex(/^(?:0[689][0-9]{8}|[0-9]{13}|[0-9]{15})$/);

const id = z.guid();
const date = z.iso.date();
const at = z.iso.datetime();
const satang = z.int().nonnegative();
const reason = textLine(200, 'กรุณาใส่เหตุผล', 'เหตุผลยาวเกินไป');

/** `id` เครื่องสร้างครั้งเดียวต่อการแจ้ง ส่งซ้ำจึงได้รายการเดียว */
export const createMembershipNoticeSchema = z.object({
  id,
  plan: membershipPlanSchema,
  /** ยอดใน QR ที่ร้านเห็น เซิร์ฟเวอร์ไม่รับถ้าราคาเปลี่ยนไปแล้ว */
  amountSatang: satang,
  payerName: textLine(120, 'กรุณาใส่ชื่อบัญชีที่ใช้โอน', 'ชื่อบัญชียาวเกินไป'),
  transferredAt: at,
});

export const rejectMembershipNoticeSchema = z.object({ reason });
export const voidMembershipPaymentSchema = z.object({ reason });

const MAX_AMOUNT_SATANG = 100_000_000;
/** ทีมงานบันทึกเอง `free` คือเพิ่มวันโดยไม่มีเงินเข้า */
export const recordMembershipPaymentSchema = z.discriminatedUnion('method', [
  z.object({
    id,
    method: z.enum(['transfer', 'cash']),
    plan: membershipPlanSchema,
    amountSatang: z.int().positive().max(MAX_AMOUNT_SATANG),
    paidAt: at,
    note: reason,
  }),
  z.object({ id, method: z.literal('free'), days: z.int().min(1).max(366), note: reason }),
]);

export const operatorSearchSchema = z.object({
  search: z
    .string()
    // ฐานข้อมูลไม่รับอักขระควบคุมบางตัว
    .transform((text) => text.replace(/\p{Cc}/gu, '').trim())
    .pipe(z.string().max(120))
    .default(''),
});

const entitlementSchema = z.object({
  /** `trial` คือช่วงทดลองใช้ และ `free` คือทีมงานเพิ่มวันให้ */
  plan: z.string(),
  paidUntil: date,
  graceDays: z.int().nonnegative(),
  status: z.enum(['active', 'grace', 'blocked']),
  daysLeft: z.int(),
  lastSaleDate: date,
});

const noticeSchema = z.object({
  id,
  plan: membershipPlanSchema,
  amountSatang: satang,
  payerName: z.string(),
  transferredAt: at,
  createdAt: at,
  status: z.enum(['pending', 'confirmed', 'rejected', 'cancelled']),
  rejectReason: z.string().nullable(),
});

const paymentSchema = z.object({
  id,
  plan: z.string(),
  method: z.string(),
  amountSatang: satang,
  periodFrom: date,
  periodTo: date,
  paidAt: at,
  /** ทีมงานยกเลิกรายการนี้แล้ว วันหมดอายุกลับไปเป็นค่าก่อนหน้า */
  voidedAt: at.nullable(),
  voidReason: z.string().nullable(),
});

/** หน้าค่าสมาชิกของเจ้าของ */
export const membershipSchema = z.object({
  /** `null` คือยังไม่เริ่มนับ ใช้ได้ไม่จำกัด */
  entitlement: entitlementSchema.nullable(),
  /** `null` คือยังไม่เปิดรับจ่ายในแอป ให้ติดต่อทีมงาน */
  offer: z
    .object({
      promptpayId: z.string(),
      payeeName: z.string(),
      plans: z.array(
        z.object({
          plan: membershipPlanSchema,
          amountSatang: satang,
          /** วันสุดท้ายที่ใช้ได้ถ้าโอนวันนี้ */
          paidUntil: date,
        }),
      ),
    })
    .nullable(),
  /** การแจ้งโอนล่าสุดที่รอตรวจ หรือที่ทีมงานไม่พบเงิน */
  notice: noticeSchema.nullable(),
  payments: z.array(paymentSchema),
});

const operatorShopSchema = z.object({
  id,
  name: z.string(),
  entitlement: entitlementSchema.nullable(),
});

const operatorNoticeSchema = noticeSchema.extend({
  /** วันสุดท้ายที่ใช้ได้ถ้ายืนยันตอนนี้ */
  paidUntilIfConfirmed: date,
});

export const operatorMembershipsSchema = z.object({
  notices: z.array(operatorNoticeSchema.extend({ shop: operatorShopSchema })),
  shops: z.array(operatorShopSchema),
});

export const operatorShopDetailSchema = operatorShopSchema.extend({
  notices: z.array(operatorNoticeSchema),
  payments: z.array(
    paymentSchema.extend({
      note: z.string().nullable(),
      recordedAt: at,
      /** เบอร์ของทีมงานที่ทำรายการ */
      recordedBy: z.string(),
      voidedBy: z.string().nullable(),
    }),
  ),
});

export type Membership = z.infer<typeof membershipSchema>;
export type MembershipNotice = z.infer<typeof noticeSchema>;
export type CreateMembershipNotice = z.infer<typeof createMembershipNoticeSchema>;
export type RecordMembershipPayment = z.infer<typeof recordMembershipPaymentSchema>;
export type OperatorMemberships = z.infer<typeof operatorMembershipsSchema>;
export type OperatorShopDetail = z.infer<typeof operatorShopDetailSchema>;
