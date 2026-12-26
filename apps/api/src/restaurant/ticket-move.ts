import type { TicketMove } from '@pos/core';
import type { ShopTransaction } from '../platform/index.ts';
import { findRoot, mergeTicket } from './tickets.ts';

type Move = Pick<TicketMove, 'from' | 'to' | 'openedBy' | 'openedAt'> & {
  shopId: string;
  deviceId: string;
  ticketId: string;
  /** บิลที่คนย้ายเห็นที่ปลายทาง */
  intoId: string | null;
  rev: number;
};

export type MoveOutcome =
  | { isMerged: boolean; tableName: string }
  /** ย้ายไปก่อนแล้ว จ่ายครบแล้ว หรือเครื่องอื่นกำลังคิดเงิน */
  | { skipped: 'moved' | 'paid' | 'paying' };

type Root = {
  id: string;
  tableId: string;
  tableName: string;
  isOpen: boolean;
  hasItems: boolean;
  claimedBy: string | null;
};

/** บิลหลักที่ตรงเงื่อนไข */
async function readRoot(
  tx: ShopTransaction,
  condition: string,
  values: readonly unknown[],
): Promise<Root | null> {
  const { rows } = await tx.query<Root>(
    `SELECT t.id, t.table_id AS "tableId", t.table_name AS "tableName", t.is_open AS "isOpen",
       EXISTS (SELECT 1 FROM pos.ticket_items i JOIN pos.tickets o
           ON o.shop_id = $1 AND o.id = i.ticket_id
         WHERE i.shop_id = $1 AND (o.id = t.id OR o.merged_into = t.id)) AS "hasItems",
       t.claimed_device_id AS "claimedBy"
     FROM pos.tickets t WHERE t.shop_id = $1 AND ${condition}`,
    [...values],
  );
  return rows[0] ?? null;
}

const readRootOf = async (tx: ShopTransaction, shopId: string, ticketId: string) =>
  readRoot(tx, 't.id = $2', [shopId, await findRoot(tx, shopId, ticketId)]);

/** บิลที่จะรวมด้วย ตามบิลที่คนย้ายเห็นไปแม้บิลนั้นย้ายโต๊ะแล้ว ถ้าจ่ายไปแล้วให้ดูที่โต๊ะ */
async function findTarget(tx: ShopTransaction, { shopId, intoId, to }: Move) {
  const seen = intoId === null ? null : await readRootOf(tx, shopId, intoId);
  if (seen?.isOpen) return seen;
  return readRoot(tx, 't.table_id = $2 AND t.is_open', [shopId, to.id]);
}

/**
 * ย้ายบิลหลักไปอีกโต๊ะ ต้องล็อกโต๊ะของร้านก่อน (ADR R4-01)
 * งานที่ไม่มีผลก็ให้เลขใหม่กับบิล เครื่องที่ย้ายไปก่อนในเครื่องตัวเองจึงได้ที่อยู่จริงกลับไป
 */
export async function moveTicket(tx: ShopTransaction, move: Move): Promise<MoveOutcome> {
  const { shopId, deviceId, ticketId, from, to, openedBy, openedAt, rev } = move;
  // งานสั่งอาจถูกกักหรือมาทีหลัง สร้างบิลว่างไว้ที่โต๊ะเดิมแล้วย้ายตามปกติ รายการจึงเข้าโต๊ะใหม่
  await tx.query(
    `INSERT INTO pos.tickets
       (shop_id, id, table_id, table_name, opened_by, opened_at, is_open, rev)
     VALUES ($1, $2, $3, $4, $5, $6, false, $7)
     ON CONFLICT (shop_id, id) DO UPDATE SET rev = EXCLUDED.rev`,
    [shopId, ticketId, from.id, from.name, openedBy, openedAt, rev],
  );
  const root = await readRootOf(tx, shopId, ticketId);
  if (!root) throw new Error('ไม่พบบิลเปิดค้างที่เพิ่งบันทึก');
  const skip = async (skipped: 'moved' | 'paid' | 'paying'): Promise<MoveOutcome> => {
    await tx.query('UPDATE pos.tickets SET rev = $3 WHERE shop_id = $1 AND id = $2', [
      shopId,
      root.id,
      rev,
    ]);
    return { skipped };
  };
  const target = await findTarget(tx, move);
  if (root.tableId !== from.id.toLowerCase() || target?.id === root.id) return skip('moved');
  if (!root.isOpen && root.hasItems) return skip('paid');
  const isPaying = (ticket: Root | null) =>
    ticket !== null && ticket.claimedBy !== null && ticket.claimedBy !== deviceId;
  if (isPaying(root) || isPaying(target)) return skip('paying');

  if (target) {
    await mergeTicket(tx, { shopId, rootId: root.id, targetId: target.id, rev });
    return { isMerged: true, tableName: target.tableName };
  }
  await tx.query(
    `UPDATE pos.tickets SET table_id = $3, table_name = $4, rev = $5
     WHERE shop_id = $1 AND id = $2`,
    [shopId, root.id, to.id, to.name, rev],
  );
  return { isMerged: false, tableName: to.name };
}
