import { type OrderCreate, toJsonNames } from '@pos/core';
import type { ShopTransaction } from '../platform/index.ts';
import type { Sender } from './handler.ts';

type SoldOrder = { orderId: string; branchId: string };
type PaidItem = NonNullable<OrderCreate['ticketItems']>[number];

/** ตัดสต๊อกของบิลหน้าร้าน ณ เวลาขาย หนึ่งรายการต่อแถวในบิล */
export async function cutStock(
  tx: ShopTransaction,
  { shopId }: Pick<Sender, 'shopId'>,
  { orderId, branchId }: SoldOrder,
): Promise<void> {
  // เรียงตามสินค้า เพื่อให้สองเครื่องที่ขายสินค้าชุดเดียวกันล็อกยอดคงเหลือตามลำดับเดียวกัน
  await tx.query(
    `INSERT INTO pos.stock_movements
       (shop_id, id, branch_id, product_id, delta_milli, reason, source_id, source_line,
        unit_cost_satang, staff_id, occurred_at)
     SELECT i.shop_id, uuidv7(), $3, i.product_id, -i.qty_milli, 'sale', i.order_id, i.line_no,
            i.unit_cost_satang, o.staff_id, o.sold_at
     FROM pos.order_items i JOIN pos.orders o ON o.shop_id = i.shop_id AND o.id = i.order_id
     WHERE i.shop_id = $1 AND i.order_id = $2 AND i.track_stock
     ORDER BY i.product_id, i.line_no`,
    [shopId, orderId, branchId],
  );
}

/**
 * ตัดสต๊อกของบิลโต๊ะ ณ เวลาที่สั่ง เพราะของออกจากชั้นตั้งแต่ตอนนั้น การนับก่อนจ่ายจึงไม่ถูกหักซ้ำ (ADR D7-01)
 * จำนวนมาจากบิลเสมอ รายการบอกแค่เวลา งานสั่งที่ยังมาไม่ถึงใช้เวลาที่บิลบอก
 * ส่วนที่ไม่รู้เวลาสั่งหรือเวลาเป็นไปไม่ได้ใช้เวลาขาย
 * หนึ่งรายการต่อสินค้าต่อเวลาสั่ง `source_line` จึงเป็นลำดับ ไม่ใช่แถวในบิล
 */
export async function cutTableStock(
  tx: ShopTransaction,
  { shopId }: Pick<Sender, 'shopId'>,
  { orderId, branchId, items }: SoldOrder & { items: readonly PaidItem[] },
): Promise<void> {
  await tx.query(
    `WITH sold AS (
       SELECT i.product_id, sum(i.qty_milli) AS qty, max(i.unit_cost_satang) AS cost,
              o.staff_id, o.sold_at, s.created_at - interval '1 day' AS earliest
       FROM pos.order_items i
       JOIN pos.orders o ON o.shop_id = $1 AND o.id = i.order_id
       JOIN pos.shops s ON s.id = $1
       WHERE i.shop_id = $1 AND i.order_id = $2 AND i.track_stock
       GROUP BY i.product_id, o.staff_id, o.sold_at, s.created_at
     ), paid AS (
       SELECT s.product_id, s.qty AS sold_qty, p.qty_milli AS qty,
              CASE WHEN p.ordered_at BETWEEN s.earliest AND s.sold_at
                THEN p.ordered_at ELSE s.sold_at END AS at,
              sum(p.qty_milli) OVER (PARTITION BY s.product_id ORDER BY p.ordered_at, p.item_id) AS upto
       FROM (
         SELECT i.item_id, i.qty_milli, coalesce(t.ordered_at, i.ordered_at) AS ordered_at,
                coalesce((t.line->>'product_id')::uuid, i.product_id) AS product_id
         FROM jsonb_to_recordset($4)
           AS i (item_id uuid, qty_milli bigint, product_id uuid, ordered_at timestamptz)
         LEFT JOIN pos.ticket_items t ON t.shop_id = $1 AND t.id = i.item_id
         WHERE coalesce((t.line->>'track_stock')::boolean, true)
       ) AS p JOIN sold s USING (product_id)
     ), timed AS (
       -- ไม่เกินจำนวนในบิล
       SELECT product_id, at, least(upto, sold_qty) - least(upto - qty, sold_qty) AS qty FROM paid
     ), cuts AS (
       SELECT product_id, at, sum(qty) AS qty FROM (
         SELECT product_id, at, qty FROM timed
         UNION ALL
         SELECT product_id, sold_at,
                qty - coalesce((SELECT sum(t.qty) FROM timed t WHERE t.product_id = sold.product_id), 0)
         FROM sold
       ) AS parts GROUP BY product_id, at HAVING sum(qty) > 0
     )
     INSERT INTO pos.stock_movements
       (shop_id, id, branch_id, product_id, delta_milli, reason, source_id, source_line,
        unit_cost_satang, staff_id, occurred_at)
     SELECT $1, uuidv7(), $3, product_id, -c.qty, 'sale', $2,
            row_number() OVER (ORDER BY product_id, c.at), s.cost, s.staff_id, c.at
     FROM cuts c JOIN sold s USING (product_id)
     ORDER BY product_id, c.at`,
    [shopId, orderId, branchId, JSON.stringify(toJsonNames(items))],
  );
}
