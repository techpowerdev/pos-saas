import { z } from 'zod';

const DAY_MS = 24 * 60 * 60 * 1000;
/** ช่วงยาวสุดที่ดูได้ในครั้งเดียว นับวันแรกและวันสุดท้ายด้วย */
export const MAX_REPORT_DAYS = 92;
const FIRST_REPORT_DAY = '2000-01-01';
/** ปีตั้งแต่นี้ไปคือ พ.ศ. ที่ใส่ผิด */
const LAST_REPORT_DAY = '2399-12-31';

/** ช่วงที่เซิร์ฟเวอร์แปลงเป็นวันที่ เพราะเวลาตัดวันเป็นของร้าน */
export const REPORT_PERIODS = ['today', 'yesterday', 'last_7_days', 'this_month'] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];

/** วันที่แบบ YYYY-MM-DD รวมวันสุดท้าย */
export type ReportRange = { from: string; to: string };

const addDays = (date: string, days: number) =>
  new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);

export const countDays = ({ from, to }: ReportRange): number =>
  (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;

export const daysInRange = (range: ReportRange): string[] =>
  Array.from({ length: countDays(range) }, (_, index) => addDays(range.from, index));

/** `today` คือวันที่ขายปัจจุบันของร้าน */
export function periodRange(period: ReportPeriod, today: string): ReportRange {
  const yesterday = addDays(today, -1);
  return {
    today: { from: today, to: today },
    yesterday: { from: yesterday, to: yesterday },
    last_7_days: { from: addDays(today, -6), to: today },
    this_month: { from: `${today.slice(0, 7)}-01`, to: today },
  }[period];
}

/** ข้อความบอกวิธีแก้ `null` คือใช้ช่วงนี้ได้ */
export function rangeProblem(range: ReportRange): string | null {
  const { from, to } = range;
  if (![from, to].every((date) => z.iso.date().safeParse(date).success)) {
    return 'เลือกวันเริ่มและวันสุดท้ายให้ครบ';
  }
  if (from < FIRST_REPORT_DAY || to > LAST_REPORT_DAY || from > LAST_REPORT_DAY) {
    return 'ปีไม่ถูกต้อง ให้ใส่เป็น ค.ศ. เช่น 2026';
  }
  if (from > to) return 'วันเริ่มต้องไม่อยู่หลังวันสุดท้าย';
  return countDays(range) > MAX_REPORT_DAYS ? `เลือกช่วงวันที่ได้ไม่เกิน ${MAX_REPORT_DAYS} วัน` : null;
}

export type SalesReportQuery = { period: ReportPeriod } | ReportRange;

/** ช่วงสำเร็จรูปหรือวันที่ อย่างใดอย่างหนึ่ง */
export const salesReportQuerySchema = z
  .object({
    period: z.enum(REPORT_PERIODS).optional(),
    from: z.string().optional(),
    to: z.string().optional(),
  })
  .transform(({ period, from, to }, context): SalesReportQuery => {
    if (period && from === undefined && to === undefined) return { period };
    const range = { from: from ?? '', to: to ?? '' };
    const message = period ? 'เลือกช่วงสำเร็จรูปหรือวันที่ อย่างใดอย่างหนึ่ง' : rangeProblem(range);
    if (message) context.addIssue({ code: 'custom', message });
    return range;
  });

const satang = z.int();
const count = z.int().min(0);
const paymentMethod = z.enum(['cash', 'promptpay', 'transfer', 'card']);

export const salesReportSchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  /** เวลาที่อ่านข้อมูล */
  readAt: z.iso.datetime(),
  billCount: count,
  /** หลังหักส่วนลด รวม VAT ก่อนหักคืนเงิน ยอดแยกทุกแบบด้านล่างก็ก่อนหักคืนเงิน */
  totalSatang: satang,
  /** หลังหักคืนเงิน ติดลบได้ */
  netSatang: satang,
  /** ใบที่คืนในช่วงนี้ บิลเดิมอาจขายก่อนหน้า */
  refunds: z.object({
    count,
    totalSatang: satang,
    /** เฉพาะวิธีที่มียอด เรียงจากมาก */
    methods: z.array(z.object({ method: paymentMethod, amountSatang: satang })),
  }),
  /** รวมอยู่ใน `totalSatang` แล้ว แต่ไม่อยู่ในยอดของสินค้า */
  serviceChargeSatang: satang,
  averageSatang: satang.nullable(),
  /** หลังหักคืนเงิน `null` คือไม่มีรายการไหนมีต้นทุน */
  grossProfitSatang: satang.nullable(),
  /** ยอดขายของสินค้าที่ไม่มีต้นทุน ซึ่งไม่ได้นับในกำไร */
  uncosted: z.object({ productCount: count, totalSatang: satang }),
  /** ครบทุกวันในช่วง วันที่ไม่มีบิลเป็น 0 */
  days: z.array(
    z.object({
      date: z.iso.date(),
      billCount: count,
      totalSatang: satang,
      refundSatang: satang,
    }),
  ),
  /** มีเฉพาะเมื่อดูวันเดียว */
  hours: z.array(z.object({ hour: z.int().min(0).max(23), totalSatang: satang })),
  /** เฉพาะวิธีที่มียอด เรียงจากมาก */
  payments: z.array(
    z.object({
      method: paymentMethod,
      amountSatang: satang,
    }),
  ),
  topProducts: z.array(
    z.object({
      productId: z.guid(),
      name: z.string(),
      unitName: z.string(),
      qtyMilli: z.int(),
      totalSatang: satang,
    }),
  ),
  /** เครื่องที่ใช้งานอยู่ ใช้บอกว่ายอดครบหรือยัง */
  registers: z.array(
    z.object({
      id: z.guid(),
      name: z.string(),
      /** จำนวนที่เครื่องแจ้งครั้งล่าสุด */
      pendingOps: count,
      lastSeenAt: z.iso.datetime().nullable(),
    }),
  ),
  /** บิลที่ต้องตรวจของทุกวัน ยังไม่รวมในยอด */
  quarantined: z.object({ billCount: count, totalSatang: satang }),
});
export type SalesReport = z.infer<typeof salesReportSchema>;
