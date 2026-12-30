import { z } from 'zod';

const id = z.uuid();
const time = z.iso.datetime({ offset: true });

/** 1,000,000 หน่วย กันการพิมพ์เลขเกินมา */
export const MAX_STOCK_MILLI = 1_000_000_000;

/** เรื่องที่คนบันทึกเอง `count` คือนับใหม่ */
export const STOCK_KINDS = ['receive', 'waste', 'own_use', 'count'] as const;
export type StockKind = (typeof STOCK_KINDS)[number];

const move = {
  kind: z.enum(STOCK_KINDS),
  productId: id,
  /** จำนวนที่ขยับ ไม่มีเครื่องหมาย ส่วน `count` คือจำนวนที่นับได้ */
  qtyMilli: z.int().min(0).max(MAX_STOCK_MILLI),
};
type Quantity = { kind: StockKind; qtyMilli: number };
const hasEffect = ({ kind, qtyMilli }: Quantity) => kind === 'count' || qtyMilli > 0;
const NO_EFFECT = 'จำนวนต้องมากกว่า 0';

/** เนื้อหาของงาน `stock.move` รหัสรายการสต๊อกอยู่ใน `entityId` */
export const stockMoveSchema = z
  .strictObject({ ...move, staffId: id, approvedBy: id.nullable() })
  .refine(hasEffect, NO_EFFECT);
export type StockMove = z.infer<typeof stockMoveSchema>;

/** เจ้าของปรับจากมือถือที่ไม่ได้จับคู่ แอปสร้างรหัสเอง ส่งซ้ำจึงได้รายการเดิม */
export const createStockMovementSchema = z
  .strictObject({ id, ...move })
  .refine(hasEffect, NO_EFFECT);
export type CreateStockMovement = z.infer<typeof createStockMovementSchema>;

/** ยอดที่เปลี่ยน `null` คือนับใหม่ ซึ่งตั้งยอดแทนการบวกลบ */
export function stockDelta({ kind, qtyMilli }: Quantity): number | null {
  if (kind === 'count') return null;
  return kind === 'receive' ? qtyMilli : -qtyMilli;
}

export const onHandSchema = z.object({ onHandMilli: z.int() });

/** คำตอบหลังปรับจากมือถือเจ้าของ */
export const stockResultSchema = onHandSchema.extend({
  /** มีการนับที่ใหม่กว่าแล้ว ครั้งนี้จึงไม่เปลี่ยนยอด */
  superseded: z.boolean(),
});
export type StockResult = z.infer<typeof stockResultSchema>;

/** รายการล่าสุดของสินค้าหนึ่งตัว ไม่มีต้นทุนเพราะคนขายเห็น */
export const stockHistorySchema = onHandSchema.extend({
  movements: z.array(
    z.object({
      id,
      /** แอปรุ่นเก่าอาจเจอเหตุผลใหม่ */
      reason: z.string(),
      deltaMilli: z.int(),
      /** จำนวนที่นับได้ ไม่มีเมื่อไม่ใช่การนับ นับไว้ก่อนมีช่องนี้ หรือเซิร์ฟเวอร์เป็นรุ่นเก่า */
      countedMilli: z.int().nullable().optional(),
      staffName: z.string().nullable(),
      occurredAt: time,
    }),
  ),
});
export type StockHistory = z.infer<typeof stockHistorySchema>;

/** ยอดคงเหลือที่ส่งลงเครื่อง สินค้าที่ไม่มีในชุดเต็มคือ 0 */
export const stockPullSchema = z.object({
  deviceId: id,
  /** เวลาของฐานข้อมูลตอนอ่าน ส่งกลับเป็น `since` ในครั้งถัดไป */
  serverTime: time,
  /** ลำดับงานล่าสุดของเครื่องนี้ที่รวมในยอดแล้ว */
  lastSeq: z.int().nonnegative(),
  balances: z.array(z.object({ productId: id, onHandMilli: z.int() })),
});
export type StockPull = z.infer<typeof stockPullSchema>;

type StockLevel = { trackStock: boolean; lowStockMilli: number | null };

/** "ใกล้หมด" คือเหลือไม่เกินที่เจ้าของตั้ง ไม่ตั้ง ไม่ตัดสต๊อก หรือไม่รู้ยอด (`null`) คือไม่เตือน */
export const isLow = (
  { trackStock, lowStockMilli }: StockLevel,
  onHandMilli: number | null,
): boolean =>
  trackStock && lowStockMilli !== null && onHandMilli !== null && onHandMilli <= lowStockMilli;

const QUANTITY_PATTERN = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{0,3}))?$/;

/** แปลงจำนวนที่คนพิมพ์เป็นหนึ่งในพันของหน่วย คืน `null` เมื่ออ่านไม่ได้ เกินเพดาน หรือเป็นเศษของชิ้น */
export function parseQuantity(text: string, sellBy: 'piece' | 'weight'): number | null {
  const [, whole = '', fraction = ''] = QUANTITY_PATTERN.exec(text.trim()) ?? [];
  if (!whole) return null;
  const milli = Number(whole.replaceAll(',', '') + fraction.padEnd(3, '0'));
  if (milli > MAX_STOCK_MILLI || (sellBy === 'piece' && milli % 1000 !== 0)) return null;
  return milli;
}
