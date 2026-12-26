import { z } from 'zod';
import { TICKET_CANCEL_REASONS } from './tables.ts';

const id = z.uuid();
const rev = z.int().nonnegative();
const time = z.iso.datetime({ offset: true });
const name = z.string().min(1).max(200);
const satang = z.int().nonnegative();
const qtyMilli = z.int().positive();

/** จำนวนในหน่วย 1/1000 ของรายการหนึ่ง รวมจากทุกเครื่อง */
export type TicketItemAmounts = {
  orderedMilli: number;
  cancelledMilli: number;
  settledMilli: number;
};

/**
 * จำนวนที่ยังไม่จ่าย ไม่ขึ้นกับลำดับที่แถวมาถึง (ADR R3-01)
 * สองเครื่องยกเลิกของเดียวกันโดยไม่รู้กันได้ จึงกันไม่ให้ติดลบ
 */
export const unpaidMilli = ({ orderedMilli, cancelledMilli, settledMilli }: TicketItemAmounts) =>
  Math.max(0, orderedMilli - cancelledMilli - settledMilli);

/** สิ่งที่สั่งหนึ่งแถว เก็บชื่อและราคาตอนสั่ง ไม่มีส่วนลด เพราะใส่ตอนคิดเงิน */
export const ticketLineSchema = z.strictObject({
  productId: id,
  name,
  sellBy: z.enum(['piece', 'weight']),
  unitName: name,
  modifiers: z.array(z.strictObject({ id, name, priceSatang: satang })).max(100),
  modifiersSatang: satang,
  unitPriceSatang: satang,
  taxCategory: z.enum(['vat', 'exempt']),
  trackStock: z.boolean(),
});
export type TicketLine = z.infer<typeof ticketLineSchema>;

const ticketClaimSchema = z.object({
  deviceId: id,
  registerName: z.string(),
  staffName: z.string(),
  claimedAt: time,
});
export type TicketClaim = z.infer<typeof ticketClaimSchema>;

/** สิ่งที่เปลี่ยนหลังเลขที่เครื่องมี แอปรุ่นเก่าอ่านคำตอบรุ่นใหม่ได้เพราะตัดช่องที่ไม่รู้จักทิ้ง */
export const ticketChangesSchema = z.object({
  /** ให้ส่งเลขนี้ในการถามครั้งถัดไป */
  rev,
  /** ได้ทุกโต๊ะที่ยังไม่จ่าย โต๊ะที่ส่งแล้วแต่ไม่อยู่ในนี้คือจ่ายครบแล้ว */
  isFull: z.boolean(),
  tickets: z.array(
    z.object({
      id,
      tableId: id,
      tableName: z.string(),
      openedBy: id,
      openedAt: time,
      /** บิลหลักที่รายการของบิลนี้รวมอยู่ `null` คือเป็นบิลหลักเอง */
      mergedInto: id.nullable(),
      /** ยังมีรายการที่ไม่ได้จ่าย บิลที่ถูกรวมให้ดูที่บิลหลัก */
      isOpen: z.boolean(),
      /** เครื่องที่กำลังคิดเงิน */
      claim: ticketClaimSchema.nullable(),
    }),
  ),
  // สามรายการนี้มีเฉพาะของโต๊ะที่ยังไม่จ่าย
  items: z.array(
    z.object({
      id,
      ticketId: id,
      roundId: id,
      /** ลำดับในรอบ */
      position: z.int().nonnegative(),
      orderedBy: id,
      orderedAt: time,
      registerName: z.string(),
      qtyMilli,
      line: z.object(ticketLineSchema.shape),
      /** ชื่อโต๊ะตอนสั่ง ต่างจากโต๊ะของบิลเมื่อย้ายหรือรวม ไม่มีในรายการก่อน R4 */
      tableName: z.string().nullish(),
    }),
  ),
  cancels: z.array(
    z.object({
      id,
      itemId: id,
      qtyMilli,
      reason: z.enum(TICKET_CANCEL_REASONS),
      cancelledBy: id,
      cancelledAt: time,
    }),
  ),
  settlements: z.array(z.object({ orderId: id, itemId: id, qtyMilli })),
});
export type TicketChanges = z.infer<typeof ticketChangesSchema>;

export const claimTicketSchema = z.strictObject({
  /** เลขล่าสุดที่เครื่องมี คำตอบได้สิ่งที่เปลี่ยนมาด้วย */
  since: rev,
  staffId: id,
  /** การจองที่คนขายเห็นก่อนกดคิดเงินแทน ถ้าเปลี่ยนไปแล้วต้องให้ดูใหม่ */
  takeOver: z.strictObject({ deviceId: id, claimedAt: time }).nullable(),
});

/** การจองที่เครื่องต้องการเลิก คำขอที่มาช้าจึงไม่ไปเลิกการจองครั้งใหม่ แอปรุ่นก่อนไม่ส่งมา */
export const releaseTicketQuerySchema = z.object({ claimedAt: time.optional() });

/** `isClaimed` เป็นเท็จเมื่อเครื่องอื่นจองอยู่หรือโต๊ะจ่ายแล้ว ดูสาเหตุได้จาก `changes` */
export const claimResultSchema = z.object({
  isClaimed: z.boolean(),
  changes: ticketChangesSchema,
});
export type ClaimResult = z.infer<typeof claimResultSchema>;
