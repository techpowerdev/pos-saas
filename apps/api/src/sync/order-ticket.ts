import { formatDocumentNo, type OrderCreate, toJsonNames } from '@pos/core';
import type { ShopTransaction } from '../platform/index.ts';
import {
  findRootsOfItems,
  lockTickets,
  readItemAmounts,
  readSameItems,
  refreshTicket,
} from '../restaurant/index.ts';
import { type ReceivedOperation, Rejected, type Sender } from './handler.ts';

type PaidItems = { items: NonNullable<OrderCreate['ticketItems']>; rev: number };

/** จำนวนที่คิดเงินไปแล้ว และเกินที่สั่ง */
type Excess = { id: string; qtyMilli: number; receiptNo: string; soldAt: string };

/**
 * บิลนี้ต้องไม่คิดเงินรายการที่บิลอื่นคิดไปแล้ว ล็อกโต๊ะไว้จนบันทึกเสร็จ (ADR R3-01)
 * ส่วนที่เกินนับเป็นชิ้นที่เหมือนกันและยังไม่จ่ายก่อน ไม่พอจึงกัก (ADR R5-02)
 * `null` คือบิลที่ไม่บอกรายการของโต๊ะ เช่น บิลหน้าร้าน หรือบิลจากแอปรุ่นก่อน
 */
export async function requireUnpaidItems(
  tx: ShopTransaction,
  { shopId }: Sender,
  { payload: { ticketItems: items, lines, soldAt }, waived }: ReceivedOperation<OrderCreate>,
): Promise<PaidItems | null> {
  if (!items) return null;
  const rev = await lockTickets(tx, shopId);
  await requireSameQuantities(tx, shopId, items, lines);
  if (waived.includes('ticket_already_paid')) return { items, rev };
  const itemIds = items.map(({ itemId }) => itemId);
  const known = await readItemAmounts(tx, shopId, itemIds);
  const paidBefore = await readPaidBefore(tx, shopId, itemIds);
  const settled = new Map<string, number>();
  const excesses: Excess[] = [];
  for (const [index, { itemId, qtyMilli, orderedMilli: claimedMilli }] of items.entries()) {
    const id = itemId.toLowerCase();
    // บิลที่แยกมาถึงก่อนงานสั่งได้ เครื่องที่ปิดบิลจึงบอกจำนวนที่สั่งมาด้วย (ADR R4-02)
    const orderedMilli = known.get(id)?.orderedMilli ?? claimedMilli;
    const earlier = paidBefore.get(id);
    // แอปรุ่นก่อนไม่บอกจำนวนที่สั่ง มีบิลอื่นคิดเงินไปแล้วจึงถือว่าซ้ำ
    if (earlier && orderedMilli === undefined) {
      throw new Rejected('ticket_already_paid', earlier.receiptNo);
    }
    if (orderedMilli !== undefined && qtyMilli > orderedMilli) {
      throw new Rejected('amount_mismatch', `ticketItems.${index}.qtyMilli`);
    }
    const leftMilli = earlier ? Math.max(0, (orderedMilli ?? 0) - earlier.qtyMilli) : qtyMilli;
    const fitMilli = Math.min(qtyMilli, leftMilli);
    if (fitMilli > 0) settled.set(id, fitMilli);
    if (earlier && fitMilli < qtyMilli) {
      excesses.push({ id, qtyMilli: qtyMilli - fitMilli, receiptNo: earlier.receiptNo, soldAt });
    }
  }
  // หลังรู้ว่าบิลนี้ใช้ทุกรายการของตัวเองไปเท่าไรแล้ว จะได้ไม่นับชิ้นเดียวสองครั้ง
  for (const excess of excesses) await settleSameItems(tx, shopId, excess, settled);
  const claims = new Map(items.map((item) => [item.itemId.toLowerCase(), item]));
  return {
    items: [...settled].map(([itemId, qtyMilli]) => ({ ...claims.get(itemId), itemId, qtyMilli })),
    rev,
  };
}

/** เพิ่มส่วนที่เกินลงใน `settled` ของชิ้นที่เหมือนกัน */
async function settleSameItems(
  tx: ShopTransaction,
  shopId: string,
  { id, qtyMilli, receiptNo, soldAt }: Excess,
  settled: Map<string, number>,
): Promise<void> {
  let left = qtyMilli;
  for (const same of await readSameItems(tx, shopId, id, soldAt)) {
    const used = settled.get(same.id) ?? 0;
    const added = Math.min(left, Math.max(0, same.unpaidMilli - used));
    if (added > 0) settled.set(same.id, used + added);
    left -= added;
  }
  if (left > 0) throw new Rejected('ticket_already_paid', receiptNo);
}

/**
 * บิลของโต๊ะมีแต่สิ่งที่สั่งแล้ว จำนวนที่บอกว่าคิดเงินจึงต้องเท่ากับที่อยู่ในบิล
 * ไม่งั้นรายการหายจากโต๊ะโดยร้านไม่ได้เก็บเงิน
 */
async function requireSameQuantities(
  tx: ShopTransaction,
  shopId: string,
  items: PaidItems['items'],
  lines: OrderCreate['lines'],
): Promise<void> {
  const { rows } = await tx.query<{ id: string; product_id: string }>(
    `SELECT id, line->>'product_id' AS product_id FROM pos.ticket_items
     WHERE shop_id = $1 AND id = ANY ($2::uuid[])`,
    [shopId, items.map(({ itemId }) => itemId)],
  );
  const productOf = new Map(rows.map((row) => [row.id, row.product_id.toLowerCase()]));
  // รายการที่ยังมาไม่ถึงไม่รู้ว่าเป็นสินค้าอะไร จึงเทียบได้แค่จำนวนรวม
  const isAllKnown = productOf.size === items.length;
  const left = new Map<string, number>();
  const add = (productId: string | undefined, qtyMilli: number) => {
    const key = (isAllKnown && productId?.toLowerCase()) || '';
    left.set(key, (left.get(key) ?? 0) + qtyMilli);
  };
  for (const { productId, qtyMilli } of lines) add(productId, qtyMilli);
  for (const { itemId, qtyMilli } of items) add(productOf.get(itemId.toLowerCase()), -qtyMilli);
  if ([...left.values()].some((qtyMilli) => qtyMilli !== 0)) {
    throw new Rejected('amount_mismatch', 'ticketItems');
  }
}

/** จำนวนที่คิดเงินไปแล้วของแต่ละรายการ และเลขของบิลแรก */
async function readPaidBefore(
  tx: ShopTransaction,
  shopId: string,
  itemIds: readonly string[],
): Promise<Map<string, { qtyMilli: number; receiptNo: string }>> {
  const { rows } = await tx.query<{
    id: string;
    qty_milli: number;
    prefix: string;
    doc_no: number;
  }>(
    `SELECT DISTINCT ON (p.item_id) p.item_id AS id, s.prefix, d.doc_no::float8 AS doc_no,
       (sum(p.qty_milli) OVER (PARTITION BY p.item_id))::float8 AS qty_milli
     FROM pos.ticket_settlements p
     JOIN pos.orders o ON o.shop_id = $1 AND o.id = p.order_id
     JOIN pos.documents d ON d.shop_id = $1 AND d.order_id = o.id
       AND d.doc_type IN ('receipt', 'tax_abbreviated')
     JOIN pos.doc_series s ON s.shop_id = $1 AND s.id = d.series_id
     WHERE p.shop_id = $1 AND p.item_id = ANY ($2::uuid[])
     ORDER BY p.item_id, o.received_at, o.id`,
    [shopId, itemIds],
  );
  return new Map(
    rows.map((row) => [
      row.id,
      { qtyMilli: row.qty_milli, receiptNo: formatDocumentNo(row.prefix, row.doc_no) },
    ]),
  );
}

/** จำว่าบิลนี้คิดเงินรายการไหนไปแล้ว ถ้าจ่ายครบ โต๊ะว่างในทุกเครื่อง */
export async function settleItems(
  tx: ShopTransaction,
  { shopId, deviceId }: Sender,
  orderId: string,
  { items, rev }: PaidItems,
): Promise<void> {
  await tx.query(
    `INSERT INTO pos.ticket_settlements (shop_id, order_id, item_id, qty_milli, rev)
     SELECT $1, $2, item_id, qty_milli, $3
     FROM jsonb_to_recordset($4) AS paid (item_id uuid, qty_milli bigint)`,
    [shopId, orderId, rev, JSON.stringify(toJsonNames(items))],
  );
  const roots = await findRootsOfItems(
    tx,
    shopId,
    items.map(({ itemId }) => itemId),
  );
  // มีรายการมาเพิ่มระหว่างคิดเงิน โต๊ะยังไม่ว่าง แต่เครื่องนี้คิดเงินเสร็จแล้ว
  await tx.query(
    `UPDATE pos.tickets SET claimed_device_id = NULL, claimed_staff_id = NULL, claimed_at = NULL
     WHERE shop_id = $1 AND id = ANY ($2::uuid[]) AND claimed_device_id = $3`,
    [shopId, roots, deviceId],
  );
  for (const rootId of roots) await refreshTicket(tx, { shopId, rootId, rev });
}
