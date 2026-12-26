import { fromJsonNames, type TicketChanges, ticketChangesSchema } from '@pos/core';
import type { ShopTransaction } from '../platform/index.ts';

/** เครื่องที่ห่างไปนานจนโต๊ะเปลี่ยนเกินจำนวนนี้ได้ชุดเต็มแทน ซึ่งเล็กกว่า */
const MAX_CHANGED_TICKETS = 500;

/** บิลเปิดค้างที่บิลหลักยังไม่จ่าย พร้อมบิลที่รวมอยู่ในนั้น */
const OPEN_TICKETS = `
  SELECT id FROM pos.tickets WHERE shop_id = $1 AND is_open
  UNION ALL
  SELECT t.id FROM pos.tickets root
    JOIN pos.tickets t ON t.shop_id = $1 AND t.merged_into = root.id
  WHERE root.shop_id = $1 AND root.is_open`;

const list = (rows: string) => `(SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]') FROM (${rows}) r)`;

/** ชุดเต็มไม่ส่งบิลที่จ่ายแล้ว ส่วนชุดที่เปลี่ยนต้องส่ง เครื่องจึงรู้ว่าโต๊ะว่าง */
const CHANGES_SQL = `
  WITH open AS MATERIALIZED (${OPEN_TICKETS}),
  item AS MATERIALIZED (
    SELECT i.* FROM pos.ticket_items i JOIN open ON open.id = i.ticket_id WHERE i.shop_id = $1)
  SELECT
    ${list(`SELECT t.id, t.table_id, t.table_name, t.opened_by, t.opened_at, t.merged_into, t.is_open,
        CASE WHEN t.claimed_at IS NOT NULL THEN jsonb_build_object(
          'device_id', t.claimed_device_id, 'register_name', g.name, 'staff_name', s.name,
          'claimed_at', t.claimed_at) END AS claim
      FROM pos.tickets t
      LEFT JOIN pos.devices d ON d.shop_id = $1 AND d.id = t.claimed_device_id
      LEFT JOIN pos.registers g ON g.shop_id = $1 AND g.id = d.register_id
      LEFT JOIN pos.staff s ON s.shop_id = $1 AND s.id = t.claimed_staff_id
      WHERE t.shop_id = $1 AND t.rev > $2 AND (NOT $3 OR t.id IN (SELECT id FROM open))`)} AS tickets,
    ${list(`SELECT i.id, i.ticket_id, i.round_id, i.position, i.ordered_by, i.ordered_at,
        g.name AS register_name, i.qty_milli, i.line, i.table_name
      FROM item i
      JOIN pos.devices d ON d.shop_id = $1 AND d.id = i.device_id
      JOIN pos.registers g ON g.shop_id = $1 AND g.id = d.register_id
      WHERE i.rev > $2`)} AS items,
    ${list(`SELECT c.id, c.item_id, c.qty_milli, c.reason, c.cancelled_by, c.cancelled_at
      FROM item i JOIN pos.ticket_cancels c ON c.shop_id = $1 AND c.item_id = i.id
      WHERE c.rev > $2`)} AS cancels,
    ${list(`SELECT p.order_id, p.item_id, p.qty_milli
      FROM item i JOIN pos.ticket_settlements p ON p.shop_id = $1 AND p.item_id = i.id
      WHERE p.rev > $2`)} AS settlements`;

/** โต๊ะที่เปลี่ยนหลังเลข `since` ถ้าไม่มีอะไรเปลี่ยนตอบโดยไม่อ่านรายการ */
export async function readTicketChanges(
  tx: ShopTransaction,
  shopId: string,
  since: number,
): Promise<TicketChanges> {
  // อ่านเลขก่อน แถวที่บันทึกระหว่างนี้มีเลขใหม่กว่า จึงได้ซ้ำในครั้งถัดไป ไม่ตกหล่น
  const { rows: revs } = await tx.query<{ rev: number; changed: number }>(
    `SELECT last_rev::float8 AS rev,
       (SELECT count(*)::int FROM (SELECT 1 FROM pos.tickets
         WHERE shop_id = $1 AND rev > $2 LIMIT ${MAX_CHANGED_TICKETS + 1}) c) AS changed
     FROM pos.ticket_revs WHERE shop_id = $1`,
    [shopId, since],
  );
  const { rev = 0, changed = 0 } = revs[0] ?? {};
  // เลขใหม่กว่าเซิร์ฟเวอร์คือฐานข้อมูลถูกกู้ย้อน
  const isFull = since === 0 || since > rev || changed > MAX_CHANGED_TICKETS;
  if (!isFull && since === rev) {
    return { rev, isFull, tickets: [], items: [], cancels: [], settlements: [] };
  }
  const { rows } = await tx.query<object>(CHANGES_SQL, [shopId, isFull ? 0 : since, isFull]);
  return ticketChangesSchema.parse({ ...(fromJsonNames({ ...rows[0] }) as object), rev, isFull });
}
