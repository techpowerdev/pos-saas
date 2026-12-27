import { formatDocumentNo, type TicketOrder } from '@pos/core';
import { audit } from '../account/index.ts';
import type { ShopTransaction } from '../platform/index.ts';
import type { ReceivedOperation, Sender } from './handler.ts';
import { auditTime } from './time.ts';

type Overcharge = {
  position: number;
  ordered_milli: number;
  paid_milli: number;
  bills: { prefix: string; doc_no: number }[];
  /** คนที่ปิดบิลใบล่าสุด */
  staff_id: string;
};

/**
 * บิลมาถึงก่อนงานสั่งได้ จำนวนที่สั่งจึงเพิ่งรู้ตอนนี้ (ADR R4-02)
 * ถ้าคิดเงินไปเกินให้ลงประวัติ ไม่กักงานสั่ง เพราะเครื่องอื่นต้องเห็นรายการ
 */
export async function reportOvercharges(
  tx: ShopTransaction,
  { shopId, deviceId }: Sender,
  operation: ReceivedOperation<TicketOrder>,
): Promise<void> {
  const { entityId: ticketId, occurredAt, payload } = operation;
  const overcharges = await findOvercharges(tx, shopId, payload);
  if (overcharges.length === 0) return;
  const time = await auditTime(tx, operation, occurredAt);
  for (const { position, ordered_milli, paid_milli, bills, staff_id } of overcharges) {
    const line = payload.items[position]?.line;
    await audit(tx, {
      shopId,
      deviceId,
      staffId: staff_id,
      action: 'ticket.overcharge',
      entity: 'ticket',
      entityId: ticketId,
      after: {
        table_name: payload.table.name,
        item_name: line?.name,
        unit_name: line?.unitName,
        ordered_milli,
        paid_milli,
        receipt_nos: bills.map(({ prefix, doc_no }) => formatDocumentNo(prefix, doc_no)),
      },
      ...time,
    });
  }
}

async function findOvercharges(
  tx: ShopTransaction,
  shopId: string,
  { items }: TicketOrder,
): Promise<Overcharge[]> {
  const { rows } = await tx.query<Overcharge>(
    `SELECT i.position, i.qty_milli::float8 AS ordered_milli, sum(p.qty_milli)::float8 AS paid_milli,
       jsonb_agg(jsonb_build_object('prefix', s.prefix, 'doc_no', d.doc_no)
         ORDER BY o.received_at, o.id) AS bills,
       (array_agg(o.staff_id ORDER BY o.received_at DESC, o.id DESC))[1] AS staff_id
     FROM pos.ticket_items i
     JOIN pos.ticket_settlements p ON p.shop_id = $1 AND p.item_id = i.id
     JOIN pos.orders o ON o.shop_id = $1 AND o.id = p.order_id
     JOIN pos.documents d ON d.shop_id = $1 AND d.order_id = o.id
       AND d.doc_type IN ('receipt', 'tax_abbreviated')
     JOIN pos.doc_series s ON s.shop_id = $1 AND s.id = d.series_id
     WHERE i.shop_id = $1 AND i.id = ANY ($2::uuid[])
     GROUP BY i.id, i.position, i.qty_milli
     HAVING sum(p.qty_milli) > i.qty_milli
     ORDER BY i.position`,
    [shopId, items.map(({ id }) => id)],
  );
  return rows;
}
