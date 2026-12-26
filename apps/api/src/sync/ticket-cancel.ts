import {
  type TicketCancelOperation,
  ticketCancelSchema,
  toJsonNames,
  unpaidMilli,
} from '@pos/core';
import { audit } from '../account/index.ts';
import type { ShopTransaction } from '../platform/index.ts';
import {
  findRootsOfItems,
  lockTickets,
  readItemAmounts,
  refreshTicket,
} from '../restaurant/index.ts';
import { defineHandler, type ReceivedOperation, Rejected } from './handler.ts';
import { requireRecentTimes } from './time.ts';

/** ยกเลิกสิ่งที่สั่งเข้าโต๊ะแล้ว พร้อมประวัติที่บอกด้วยว่าอีกเครื่องทำไปก่อนหรือไม่ */
export const cancelTicketItems = defineHandler(
  ticketCancelSchema,
  async (tx, { shopId, deviceId }, operation) => {
    const { entityId: ticketId, occurredAt, payload } = operation;
    const { cancelledBy, items, reason, tableName, totalSatang, isWholeTicket } = payload;
    const itemIds = items.map(({ itemId }) => itemId);
    const rev = await lockTickets(tx, shopId);
    const alreadyDone = await findAlreadyDone(tx, shopId, payload);
    await tx.query(
      `INSERT INTO pos.ticket_cancels
         (shop_id, id, item_id, qty_milli, reason, device_id, cancelled_by, cancelled_at, rev)
       SELECT $1, id, item_id, qty_milli, $2, $3, $4, $5, $6
       FROM jsonb_to_recordset($7) AS cancel (id uuid, item_id uuid, qty_milli bigint)`,
      [shopId, reason, deviceId, cancelledBy, occurredAt, rev, JSON.stringify(toJsonNames(items))],
    );
    for (const rootId of await findRootsOfItems(tx, shopId, itemIds)) {
      await refreshTicket(tx, { shopId, rootId, rev });
    }

    const [first] = items;
    const what =
      isWholeTicket || !first
        ? { action: 'ticket.cancel', details: { item_count: items.length } }
        : {
            action: 'ticket.cancel_item',
            details: {
              item_name: first.name,
              unit_name: first.unitName,
              qty_milli: first.qtyMilli,
            },
          };
    await audit(tx, {
      shopId,
      deviceId,
      staffId: cancelledBy,
      action: what.action,
      entity: 'ticket',
      entityId: ticketId,
      after: {
        table_name: tableName,
        reason,
        total_satang: totalSatang,
        ...what.details,
        ...(alreadyDone && { already_done: alreadyDone }),
      },
      ...(await auditTime(tx, operation, occurredAt)),
    });
  },
);

/** บางส่วนถูกคิดเงินหรือยกเลิกไปก่อนแล้ว จำนวนที่ยกเลิกได้จริงจึงน้อยกว่าที่คนขายกด */
async function findAlreadyDone(
  tx: ShopTransaction,
  shopId: string,
  { items }: TicketCancelOperation,
): Promise<'paid' | 'cancelled' | null> {
  const known = await readItemAmounts(
    tx,
    shopId,
    items.map(({ itemId }) => itemId),
  );
  const late = items.flatMap(({ itemId, qtyMilli }) => {
    const amounts = known.get(itemId.toLowerCase());
    return amounts && unpaidMilli(amounts) < qtyMilli ? [amounts] : [];
  });
  if (late.length === 0) return null;
  return late.some(({ settledMilli }) => settledMilli > 0) ? 'paid' : 'cancelled';
}

/** นาฬิกาเครื่องผิดก็ต้องรับการยกเลิก ไม่งั้นเครื่องอื่นเก็บเงินเกิน ประวัติจึงใช้เวลาที่ได้รับแทน */
async function auditTime(
  tx: ShopTransaction,
  operation: Pick<ReceivedOperation, 'waived'>,
  occurredAt: string,
): Promise<{ occurredAt?: string }> {
  try {
    await requireRecentTimes(tx, operation, { occurredAt });
    return { occurredAt };
  } catch (error) {
    if (error instanceof Rejected) return {};
    throw error;
  }
}
