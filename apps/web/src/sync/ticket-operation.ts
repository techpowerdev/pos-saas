import type { TicketCancelOperation, TicketLine, TicketMove, TicketOrder } from '@pos/core';
import type { CartLine, CartTable, TicketItem } from './database.ts';

/** งานของโต๊ะที่ส่งขึ้นเซิร์ฟเวอร์ ไฟล์นี้ไม่ใช้ของเบราว์เซอร์ ชุดทดสอบ image จึงเรียกได้ */

/** บิลที่ค้างจากแอปรุ่นก่อนอาจไม่มีตัวเลือกหรือการตัดสต๊อก */
export const toTicketLine = (line: CartLine): TicketLine => ({
  productId: line.productId,
  name: line.name,
  sellBy: line.sellBy,
  unitName: line.unitName,
  modifiers: (line.modifiers ?? []).map(({ id, name, priceSatang }) => ({ id, name, priceSatang })),
  modifiersSatang: line.modifiersSatang,
  unitPriceSatang: line.unitPriceSatang,
  taxCategory: line.taxCategory,
  trackStock: line.trackStock ?? false,
});

type OrderedAt = Omit<CartTable, 'mode'>;

/** หนึ่งรอบที่สั่ง รหัสรอบเป็นรหัสงาน ส่งซ้ำจึงได้รอบเดียว */
export function newTicketOrder(table: OrderedAt, items: readonly [TicketItem, ...TicketItem[]]) {
  const [{ roundId, orderedBy, orderedAt }] = items;
  return {
    opId: roundId,
    type: 'ticket.order',
    entityId: table.ticketId,
    occurredAt: orderedAt,
    payload: {
      table: { id: table.tableId, name: table.tableName },
      openedBy: table.openedBy,
      openedAt: table.openedAt,
      orderedBy,
      items: items.map(({ id, line }) => ({
        id,
        qtyMilli: line.qtyMilli,
        line: toTicketLine(line),
      })),
    } satisfies TicketOrder,
  };
}

type Cancelled = Omit<TicketCancelOperation, 'items'> & {
  items: readonly Omit<TicketCancelOperation['items'][number], 'id'>[];
};

/** สร้างครั้งเดียวต่อการกดยกเลิก เซิร์ฟเวอร์เขียนประวัติจากงานนี้ */
export const newTicketCancel = (ticketId: string, { items, ...cancel }: Cancelled) => ({
  opId: crypto.randomUUID(),
  type: 'ticket.cancel',
  entityId: ticketId,
  occurredAt: new Date().toISOString(),
  payload: {
    ...cancel,
    items: items.map((item) => ({ id: crypto.randomUUID(), ...item })),
  } satisfies TicketCancelOperation,
});
export type NewTicketCancel = ReturnType<typeof newTicketCancel>;

/** สร้างครั้งเดียวต่อการกดยืนยัน ใช้ทั้งย้ายและรวม */
export const newTicketMove = (ticketId: string, move: TicketMove) => ({
  opId: crypto.randomUUID(),
  type: 'ticket.move',
  entityId: ticketId,
  occurredAt: new Date().toISOString(),
  payload: move,
});
export type NewTicketMove = ReturnType<typeof newTicketMove>;
