import { z } from 'zod';
import { REFUND_METHODS } from '../sync/index.ts';

const id = z.guid();
const time = z.iso.datetime();
const satang = z.int();
const count = z.int().min(0);

/** กะหนึ่งกะจากข้อมูลที่เซิร์ฟเวอร์รับแล้ว */
export const shiftSummarySchema = z.object({
  id,
  registerName: z.string(),
  openedAt: time,
  openedByName: z.string(),
  /** เครื่องที่เปิดกะถูกถอดแล้ว กะที่ยังไม่ปิดจึงปิดไม่ได้ */
  isDeviceRevoked: z.boolean(),
  billCount: count,
  totalSatang: satang,
  /** เฉพาะวิธีที่มียอด */
  payments: z.array(
    z.object({
      method: z.enum(['cash', 'promptpay', 'transfer', 'card']),
      amountSatang: satang,
    }),
  ),
  openingFloatSatang: satang,
  cashSalesSatang: satang,
  /** เงินสดที่จ่ายคืนในกะนี้ บิลเดิมอาจขายในกะอื่น */
  cashRefundsSatang: satang,
  payInSatang: satang,
  payOutSatang: satang,
  /** ยอดที่ควรมีจากรายการที่เซิร์ฟเวอร์มี ต่างจากในเอกสารปิดกะได้ (ADR D2-01) */
  serverExpectedSatang: satang,
  /** `null` คือยังไม่ปิด หรือการปิดยังส่งมาไม่ถึง */
  closing: z
    .object({
      closedAt: time,
      closedByName: z.string(),
      countedSatang: satang,
      /** ยอดที่เครื่องคิดตอนปิด */
      expectedSatang: satang,
      reason: z.string().nullable(),
      countTimes: z.int().positive(),
      /** ติดลบคือขาด */
      firstDifferenceSatang: satang,
    })
    .nullable(),
});
export type ShiftSummary = z.infer<typeof shiftSummarySchema>;

export const shiftListSchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  /** เวลาที่อ่านข้อมูล */
  readAt: time,
  /** กะที่เปิดในช่วงนี้ตามวันที่ขายของเวลาเปิด ใหม่สุดก่อน */
  shifts: z.array(shiftSummarySchema),
  /** กะที่เปิดก่อนช่วงนี้และยังไม่ปิด */
  openBefore: z.object({ count, oldestOpenedAt: time.nullable() }),
  /** กะที่ลงวันที่เปิดหลังวันนี้และหลังช่วงนี้ ทั้งที่ปิดแล้วและยังไม่ปิด */
  futureShifts: z.object({ count, firstOpenedAt: time.nullable() }),
});
export type ShiftList = z.infer<typeof shiftListSchema>;

export const shiftDetailSchema = z.object({
  readAt: time,
  shift: shiftSummarySchema,
  /** เรียงจากเก่าสุด */
  refunds: z.array(
    z.object({
      id,
      documentNo: z.string(),
      receiptNo: z.string(),
      refundedAt: time,
      method: z.enum(REFUND_METHODS),
      reason: z.string(),
      totalSatang: satang,
      staffName: z.string(),
      approverName: z.string(),
    }),
  ),
  /** เรียงจากเก่าสุด */
  movements: z.array(
    z.object({
      id,
      at: time,
      kind: z.enum(['pay_in', 'pay_out']),
      amountSatang: satang,
      reason: z.string(),
      note: z.string().nullable(),
      staffName: z.string(),
      /** บันทึกหลังคนขายเห็นยอดที่ควรมีแล้ว */
      afterCount: z.boolean(),
    }),
  ),
});
export type ShiftDetail = z.infer<typeof shiftDetailSchema>;
