import { type TicketItemAmounts, unpaidMilli } from '@pos/core';
import type { ShopTransaction } from '../platform/index.ts';

/**
 * เริ่มงานที่เปลี่ยนโต๊ะ คืนเลขของการเปลี่ยนครั้งนี้
 * งานอื่นของโต๊ะในร้านเดียวกันรอจนจบ transaction เลขที่มองเห็นจึงเรียงตามลำดับที่บันทึก
 */
export async function lockTickets(tx: ShopTransaction, shopId: string): Promise<number> {
  const { rows } = await tx.query<{ rev: number }>(
    `INSERT INTO pos.ticket_revs AS r (shop_id, last_rev) VALUES ($1, 1)
     ON CONFLICT (shop_id) DO UPDATE SET last_rev = r.last_rev + 1
     RETURNING last_rev::float8 AS rev`,
    [shopId],
  );
  const rev = rows[0]?.rev;
  if (rev === undefined) throw new Error('ออกเลขของโต๊ะไม่ได้');
  return rev;
}

/** `null` คือเซิร์ฟเวอร์ยังไม่มีบิลเปิดค้างนี้ */
export async function findRoot(
  tx: ShopTransaction,
  shopId: string,
  ticketId: string,
): Promise<string | null> {
  const { rows } = await tx.query<{ root: string }>(
    'SELECT coalesce(merged_into, id) AS root FROM pos.tickets WHERE shop_id = $1 AND id = $2',
    [shopId, ticketId],
  );
  return rows[0]?.root ?? null;
}

/** บิลหลักของแต่ละรายการ ข้ามรายการที่เซิร์ฟเวอร์ยังไม่มี */
export async function findRootsOfItems(
  tx: ShopTransaction,
  shopId: string,
  itemIds: readonly string[],
): Promise<string[]> {
  const { rows } = await tx.query<{ root: string }>(
    `SELECT DISTINCT coalesce(t.merged_into, t.id) AS root
     FROM pos.ticket_items i JOIN pos.tickets t ON t.shop_id = $1 AND t.id = i.ticket_id
     WHERE i.shop_id = $1 AND i.id = ANY ($2::uuid[])`,
    [shopId, itemIds],
  );
  return rows.map(({ root }) => root);
}

const AMOUNTS_SQL = `
  i.qty_milli::float8 AS "orderedMilli",
  (SELECT coalesce(sum(qty_milli), 0)::float8 FROM pos.ticket_cancels
   WHERE shop_id = $1 AND item_id = i.id) AS "cancelledMilli",
  (SELECT coalesce(sum(qty_milli), 0)::float8 FROM pos.ticket_settlements
   WHERE shop_id = $1 AND item_id = i.id) AS "settledMilli"`;

/** จำนวนของรายการที่เซิร์ฟเวอร์มี ตามรหัส */
export async function readItemAmounts(
  tx: ShopTransaction,
  shopId: string,
  itemIds: readonly string[],
): Promise<Map<string, TicketItemAmounts>> {
  const { rows } = await tx.query<TicketItemAmounts & { id: string }>(
    `SELECT i.id, ${AMOUNTS_SQL} FROM pos.ticket_items i
     WHERE i.shop_id = $1 AND i.id = ANY ($2::uuid[])`,
    [shopId, itemIds],
  );
  return new Map(rows.map(({ id, ...amounts }) => [id, amounts]));
}

/**
 * จำนวนที่ยังไม่จ่ายของรายการที่เหมือน `itemId` ทุกช่องในบิลหลักเดียวกัน รอบเก่าอยู่ก่อน
 * ของที่ชั่งแต่ละชิ้นไม่เหมือนกัน จึงแทนกันไม่ได้ (ADR R5-02)
 * เฉพาะของที่สั่งก่อนปิดบิล เพราะรอบที่มาช้ารวมบิลเก่าเข้ากับลูกค้าชุดใหม่ได้
 */
export async function readSameItems(
  tx: ShopTransaction,
  shopId: string,
  itemId: string,
  soldAt: string,
): Promise<{ id: string; unpaidMilli: number }[]> {
  const { rows } = await tx.query<TicketItemAmounts & { id: string }>(
    `SELECT i.id, ${AMOUNTS_SQL}
     FROM pos.ticket_items paid
     JOIN pos.tickets p ON p.shop_id = $1 AND p.id = paid.ticket_id
     JOIN pos.tickets t ON t.shop_id = $1
       AND coalesce(t.merged_into, t.id) = coalesce(p.merged_into, p.id)
     JOIN pos.ticket_items i ON i.shop_id = $1 AND i.ticket_id = t.id
       AND i.id <> paid.id AND i.line = paid.line AND i.ordered_at <= $3
     WHERE paid.shop_id = $1 AND paid.id = $2 AND paid.line->>'sell_by' = 'piece'
     ORDER BY i.ordered_at, i.id`,
    [shopId, itemId, soldAt],
  );
  return rows.map(({ id, ...amounts }) => ({ id, unpaidMilli: unpaidMilli(amounts) }));
}

/** จำนวนของสินค้าที่ตัดสต๊อก ซึ่งโต๊ะสั่งหลัง `after` แต่ไม่เกิน `until` และยังไม่จ่าย ของออกจากชั้นแล้วแต่ยังไม่ถูกตัด */
export async function readUnpaidStock(
  tx: ShopTransaction,
  {
    shopId,
    productId,
    after,
    until,
  }: { shopId: string; productId: string; after: string | null; until: string },
): Promise<number> {
  const { rows } = await tx.query<TicketItemAmounts>(
    `SELECT ${AMOUNTS_SQL}
     FROM pos.tickets root
     JOIN pos.tickets t ON t.shop_id = $1 AND (t.id = root.id OR t.merged_into = root.id)
     JOIN pos.ticket_items i ON i.shop_id = $1 AND i.ticket_id = t.id
     WHERE root.shop_id = $1 AND root.is_open AND i.ordered_at <= $3
       AND ($4::timestamptz IS NULL OR i.ordered_at > $4)
       AND i.line->>'product_id' = $2::uuid::text AND (i.line->>'track_stock')::boolean`,
    [shopId, productId, until, after],
  );
  return rows.reduce((total, amounts) => total + unpaidMilli(amounts), 0);
}

/**
 * คิดใหม่ว่าบิลหลักยังมีของที่ไม่ได้จ่ายหรือไม่ ต้องเรียกทุกครั้งที่แถวของโต๊ะเปลี่ยน
 * จ่ายครบแล้วการจองหมดไป ถ้าโต๊ะเปิดบิลใหม่ไปแล้ว ของที่มาช้าจะรวมเข้าบิลใหม่
 */
export async function refreshTicket(
  tx: ShopTransaction,
  { shopId, rootId, rev }: { shopId: string; rootId: string; rev: number },
): Promise<void> {
  const { rows } = await tx.query<TicketItemAmounts>(
    `SELECT ${AMOUNTS_SQL}
     FROM pos.tickets t JOIN pos.ticket_items i ON i.shop_id = $1 AND i.ticket_id = t.id
     WHERE t.shop_id = $1 AND (t.id = $2 OR t.merged_into = $2)`,
    [shopId, rootId],
  );
  const isOpen = rows.some((amounts) => unpaidMilli(amounts) > 0);
  if (!isOpen) {
    await tx.query(
      `UPDATE pos.tickets SET is_open = false, claimed_device_id = NULL, claimed_staff_id = NULL,
         claimed_at = NULL, rev = $3
       WHERE shop_id = $1 AND id = $2`,
      [shopId, rootId, rev],
    );
    return;
  }
  const { rows: others } = await tx.query<{ id: string }>(
    `SELECT o.id FROM pos.tickets t JOIN pos.tickets o
       ON o.shop_id = $1 AND o.table_id = t.table_id AND o.is_open AND o.id <> t.id
     WHERE t.shop_id = $1 AND t.id = $2`,
    [shopId, rootId],
  );
  const target = others[0]?.id;
  if (target === undefined) {
    await tx.query(
      'UPDATE pos.tickets SET is_open = true, rev = $3 WHERE shop_id = $1 AND id = $2',
      [shopId, rootId, rev],
    );
    return;
  }
  await mergeTicket(tx, { shopId, rootId, targetId: target, rev });
}

/** รวมบิลหลักเข้าอีกบิลหลัก บิลที่เคยรวมเข้าบิลนี้ย้ายไปด้วย จึงชี้ชั้นเดียวเสมอ */
export async function mergeTicket(
  tx: ShopTransaction,
  {
    shopId,
    rootId,
    targetId,
    rev,
  }: { shopId: string; rootId: string; targetId: string; rev: number },
): Promise<void> {
  await tx.query(
    `UPDATE pos.tickets SET merged_into = $3, is_open = false, claimed_device_id = NULL,
       claimed_staff_id = NULL, claimed_at = NULL, rev = $4
     WHERE shop_id = $1 AND (id = $2 OR merged_into = $2)`,
    [shopId, rootId, targetId, rev],
  );
  await tx.query('UPDATE pos.tickets SET rev = $3 WHERE shop_id = $1 AND id = $2', [
    shopId,
    targetId,
    rev,
  ]);
}
