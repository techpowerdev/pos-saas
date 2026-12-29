import { type OrderCreate, toJsonNames } from '@pos/core';
import { audit } from '../account/index.ts';
import type { ShopTransaction } from '../platform/index.ts';
import type { ReceivedOperation, Sender } from './handler.ts';

/** เครื่องเก็บบิลที่ส่งแล้วไว้เท่านี้ หลังจากนั้นไม่มีบิลให้ส่งซ้ำ */
const RESTORE_DAYS = 30;

/**
 * สร้างสินค้าที่หายไปกับการกู้ฐานข้อมูลคืนจากเนื้อหาบิล ในสถานะเลิกขาย (ADR A11-02)
 * ร้านที่ไม่เกี่ยวกับการกู้ไม่มีผล บิลที่อ้างสินค้าที่ไม่มีจึงถูกกักตามเดิม
 */
export async function rebuildLostProducts(
  tx: ShopTransaction,
  { shopId, deviceId }: Sender,
  { entityId: orderId, payload: order }: ReceivedOperation<OrderCreate>,
): Promise<void> {
  const products = [...new Map(order.lines.map((line) => [line.productId, line])).values()]
    // เรียงเหมือนกันทุกบิล สองเครื่องที่สร้างสินค้าชุดเดียวกันจึงไม่รอกันเอง
    .sort((a, b) => (a.productId < b.productId ? -1 : 1));
  const { rows } = await tx.query<{ id: string; name: string }>(
    `INSERT INTO pos.products
       (shop_id, id, name, price_satang, sell_by, unit_name, tax_category, track_stock, archived_at)
     SELECT $1, product_id, name, unit_price_satang, sell_by, unit_name, tax_category, track_stock,
            now()
     FROM jsonb_to_recordset($2) AS line (
       product_id uuid, name text, unit_price_satang bigint, sell_by text, unit_name text,
       tax_category text, track_stock boolean)
     WHERE NOT EXISTS (SELECT 1 FROM pos.products p WHERE p.shop_id = $1 AND p.id = line.product_id)
       AND EXISTS (SELECT 1 FROM ref.restores r JOIN pos.shops s ON s.id = $1
                   WHERE r.recorded_at >= s.created_at
                     AND r.recorded_at > now() - make_interval(days => ${RESTORE_DAYS}))
     ON CONFLICT DO NOTHING
     RETURNING id, name`,
    [shopId, JSON.stringify(toJsonNames(products))],
  );
  for (const { id, name } of rows) {
    await audit(tx, {
      shopId,
      staffId: null,
      deviceId,
      action: 'product.rebuild',
      entity: 'product',
      entityId: id,
      after: { name, order_id: orderId },
    });
  }
}
