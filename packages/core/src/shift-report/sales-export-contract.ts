import { z } from 'zod';
import { salesReportSchema } from './sales-report-contract.ts';
import { shiftListSchema } from './shift-report-contract.ts';

/** เพดานของหนึ่งไฟล์ เกินนี้มือถืออาจมีหน่วยความจำไม่พอทำไฟล์ */
export const MAX_EXPORT_BILLS = 20_000;
export const MAX_EXPORT_LINES = 60_000;

/** ข้อความบอกวิธีแก้ `null` คือทำไฟล์ได้ */
export function exportProblem({ billCount, lineCount }: { billCount: number; lineCount: number }) {
  if (billCount <= MAX_EXPORT_BILLS && lineCount <= MAX_EXPORT_LINES) return null;
  const count = (value: number) => value.toLocaleString('en');
  return `ช่วงนี้มี ${count(billCount)} บิล ${count(lineCount)} รายการ ส่งออกได้ครั้งละไม่เกิน ${count(MAX_EXPORT_BILLS)} บิลและ ${count(MAX_EXPORT_LINES)} รายการ เลือกช่วงให้สั้นลงแล้วส่งออกทีละไฟล์`;
}

const satang = z.int();
const qtyMilli = z.int().positive();
const time = z.iso.datetime();
const paymentMethod = z.enum(['cash', 'promptpay', 'transfer', 'card']);

export const salesExportSchema = z.object({
  shopName: z.string(),
  timeZone: z.string(),
  /** ยอดเดียวกับบนหน้ารายงาน ทุกรายการด้านล่างอ่านพร้อมกับยอดนี้ */
  report: salesReportSchema,
  /** ครบทุกวันในช่วง `null` คือไม่มีรายการไหนของวันนั้นมีต้นทุน */
  dayProfits: z.array(z.object({ date: z.iso.date(), grossProfitSatang: satang.nullable() })),
  /** เรียงตามวันที่ขายและเวลาขาย */
  bills: z.array(
    z.object({
      receiptNo: z.string(),
      businessDate: z.iso.date(),
      soldAt: time,
      registerName: z.string(),
      staffName: z.string(),
      shiftOpenedAt: time,
      grossSatang: satang,
      /** รวมส่วนลดรายการและส่วนลดท้ายบิล */
      discountSatang: satang,
      serviceChargeSatang: satang,
      totalSatang: satang,
      /** `null` คือขายตอนร้านยังไม่จด VAT */
      vatSatang: satang.nullable(),
      payments: z.array(z.object({ method: paymentMethod, amountSatang: satang })),
      lines: z.array(
        z.object({
          name: z.string(),
          modifiers: z.array(z.string()),
          unitName: z.string(),
          qtyMilli,
          /** รวมราคาตัวเลือก */
          unitPriceSatang: satang,
          /** รวมส่วนลดท้ายบิลที่เฉลี่ยมา */
          discountSatang: satang,
          /** ค่าบริการของบิลที่เฉลี่ยมา */
          serviceChargeSatang: satang,
          netSatang: satang,
        }),
      ),
    }),
  ),
  /** ใบที่คืนในช่วงนี้ บิลเดิมอาจขายก่อนหน้า */
  refunds: z.array(
    z.object({
      documentNo: z.string(),
      receiptNo: z.string(),
      businessDate: z.iso.date(),
      refundedAt: time,
      method: paymentMethod,
      reason: z.string(),
      totalSatang: satang,
      staffName: z.string(),
      approverName: z.string(),
      items: z.array(z.object({ name: z.string(), unitName: z.string(), qtyMilli })),
    }),
  ),
  shifts: shiftListSchema.shape.shifts,
  /** เงินเข้า-ออกของกะใน `shifts` */
  movements: z.array(
    z.object({
      at: time,
      registerName: z.string(),
      kind: z.enum(['pay_in', 'pay_out']),
      amountSatang: satang,
      reason: z.string(),
      note: z.string().nullable(),
      staffName: z.string(),
    }),
  ),
});
export type SalesExport = z.infer<typeof salesExportSchema>;
