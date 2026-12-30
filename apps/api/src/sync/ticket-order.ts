import { type TicketOrder, ticketOrderSchema, toJsonNames } from '@pos/core';
import type { ShopTransaction } from '../platform/index.ts';
import { findRoot, lockTickets, refreshTicket } from '../restaurant/index.ts';
import { defineHandler, type ReceivedOperation, type Sender } from './handler.ts';
import { reportOvercharges } from './ticket-overcharge.ts';

/**
 * สั่งหนึ่งรอบเข้าโต๊ะ ถ้าอีกเครื่องเปิดโต๊ะนี้ไว้แล้ว รายการรวมเข้าบิลเดียวกัน
 * ไม่กักเพราะนาฬิกาเครื่องผิด เวลาใช้แสดงและตัดสต๊อก (ADR D7-01) แต่ถ้าเครื่องอื่นไม่เห็นรายการ ร้านจะเก็บเงินขาด
 */
export const orderToTicket = defineHandler(ticketOrderSchema, async (tx, sender, operation) => {
  const { shopId } = sender;
  const { entityId: ticketId, payload } = operation;
  const rev = await lockTickets(tx, shopId);
  const { table, openedBy, openedAt } = payload;
  // บิลเดิมได้เลขใหม่ด้วย เพราะเครื่องที่ลบบิลนี้ไปหลังจ่ายครบต้องได้กลับมาพร้อมรายการ
  await tx.query(
    `INSERT INTO pos.tickets
       (shop_id, id, table_id, table_name, opened_by, opened_at, is_open, rev)
     VALUES ($1, $2, $3, $4, $5, $6, false, $7)
     ON CONFLICT (shop_id, id) DO UPDATE SET rev = EXCLUDED.rev`,
    [shopId, ticketId, table.id, table.name, openedBy, openedAt, rev],
  );
  await insertItems(tx, sender, operation, rev);
  await resendRowsOf(tx, shopId, payload, rev);
  await reportOvercharges(tx, sender, operation);
  const rootId = await findRoot(tx, shopId, ticketId);
  if (!rootId) throw new Error('ไม่พบบิลเปิดค้างที่เพิ่งบันทึก');
  await refreshTicket(tx, { shopId, rootId, rev });
});

async function insertItems(
  tx: ShopTransaction,
  { shopId, deviceId }: Sender,
  { opId, entityId, occurredAt, payload }: ReceivedOperation<TicketOrder>,
  rev: number,
): Promise<void> {
  const items = payload.items.map((item, position) => ({ ...item, position }));
  await tx.query(
    `INSERT INTO pos.ticket_items
       (shop_id, id, ticket_id, round_id, position, device_id, ordered_by, ordered_at,
        qty_milli, line, table_name, rev)
     SELECT $1, id, $2, $3, position, $4, $5, $6, qty_milli, line, $9, $7
     FROM jsonb_to_recordset($8) AS item (id uuid, position integer, qty_milli bigint, line jsonb)`,
    [
      shopId,
      entityId,
      opId,
      deviceId,
      payload.orderedBy,
      occurredAt,
      rev,
      JSON.stringify(toJsonNames(items)),
      payload.table.name,
    ],
  );
}

/** การยกเลิกหรือคิดเงินที่มาถึงก่อนรายการ เครื่องอื่นยังไม่เคยได้ จึงต้องส่งไปพร้อมรายการ */
async function resendRowsOf(
  tx: ShopTransaction,
  shopId: string,
  { items }: TicketOrder,
  rev: number,
): Promise<void> {
  const itemIds = items.map(({ id }) => id);
  for (const table of ['ticket_cancels', 'ticket_settlements']) {
    await tx.query(
      `UPDATE pos.${table} SET rev = $3 WHERE shop_id = $1 AND item_id = ANY ($2::uuid[])`,
      [shopId, itemIds, rev],
    );
  }
}
