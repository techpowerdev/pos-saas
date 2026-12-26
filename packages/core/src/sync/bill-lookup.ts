import { z } from 'zod';
import { orderCreateSchema, REFUND_METHODS, REFUND_REASONS } from './push.ts';

/** เลขเต็มบนใบเสร็จ เช่น `R01A-000593` พิมพ์ตัวเล็กได้ */
export const receiptNoSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]\d{2}[A-Z]+-\d{6,12}$/, 'ใส่เลขบิลให้ครบตามใบเสร็จ เช่น R01A-000593');

export const billLookupQuerySchema = z.object({ documentNo: receiptNoSchema });

/**
 * นาฬิกาสองเครื่องต่างกันได้ไม่เกินเท่านี้ ใบคืนที่ลงเวลาก่อนเวลาขายมากกว่านี้จะไปหักยอดของวันก่อนวันที่ขาย
 */
export const REFUND_CLOCK_SLACK_MS = 60 * 60 * 1000;

const id = z.guid();
const time = z.iso.datetime({ offset: true });
const satang = z.int().nonnegative();
const { shape: order } = orderCreateSchema;

/** ส่วนของบิลที่ใช้แสดงและคืนเงิน ไม่มีต้นทุน ตัดช่องที่ไม่รู้จักทิ้ง แอปรุ่นเก่าจึงอ่านคำตอบรุ่นใหม่ได้ */
const soldOrderSchema = z.object({
  soldAt: order.soldAt,
  queueNo: order.queueNo,
  /** ชื่อ ณ เวลาขาย เซิร์ฟเวอร์รุ่นก่อนส่วนที่ 2 ของ R1 ไม่ส่ง */
  table: order.table.unwrap().nullish(),
  calcVersion: order.calcVersion,
  totalSatang: order.totalSatang,
  billDiscountSatang: order.billDiscountSatang,
  serviceChargeSatang: order.serviceChargeSatang,
  /** เรียงตามลำดับในบิล */
  lines: z.array(z.object(order.lines.element.shape)).min(1),
  payments: z.array(
    z.object({ method: order.payments.element.shape.method, amountSatang: satang }),
  ),
});
export type SoldOrder = z.infer<typeof soldOrderSchema>;

/** บิลหนึ่งใบตามที่เซิร์ฟเวอร์รู้ตอน `serverTime` */
export const serverBillSchema = z.object({
  serverTime: time,
  orderId: id,
  documentNo: z.string(),
  order: soldOrderSchema,
  sellerName: z.string(),
  /** ออกใบกำกับภาษีแล้ว จึงยังคืนในระบบไม่ได้ (spec D3) */
  isTaxInvoice: z.boolean(),
  soldBy: z.object({
    deviceId: id,
    registerName: z.string(),
    /** ขาดการติดต่อนานอาจมีใบคืนที่ยังไม่ส่ง */
    lastSeenAt: time.nullable(),
  }),
  /** ใบคืนที่เซิร์ฟเวอร์รับแล้ว เรียงจากเก่าสุด */
  refunds: z.array(
    z.object({
      id,
      documentNo: z.string(),
      refundedAt: time,
      method: z.enum(REFUND_METHODS),
      reason: z.enum(REFUND_REASONS),
      totalSatang: satang,
      staffName: z.string(),
      approverName: z.string(),
      lines: z.array(
        z.object({ lineNo: z.int().positive(), qtyMilli: z.int().positive(), netSatang: satang }),
      ),
    }),
  ),
});
export type ServerBill = z.infer<typeof serverBillSchema>;
