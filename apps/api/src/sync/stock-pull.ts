import { type StockPull, stockPullSchema } from '@pos/core';
import type { Database } from '../platform/index.ts';
import type { Sender } from './handler.ts';

/** รายการที่เริ่มก่อนแต่บันทึกเสร็จหลังการดึงครั้งก่อนมีเวลาเก่ากว่า จึงดึงซ้อนช่วงนี้เสมอ */
const OVERLAP = '5 minutes';

/**
 * ยอดคงเหลือของสาขานี้ที่เปลี่ยนหลัง `since` ถ้าเป็น `null` คือทั้งหมด (ADR D1-01)
 * อ่านยอดกับลำดับงานในคำสั่งเดียว เครื่องจึงรู้แน่ว่างานไหนรวมในยอดแล้ว
 */
export async function pullStock(
  database: Database,
  { shopId, deviceId, registerId }: Sender,
  since: string | null,
): Promise<StockPull> {
  return database.withShop(shopId, async (tx) => {
    const { rows } = await tx.query<{ now: Date; last_seq: string; balances: unknown }>(
      `SELECT now(),
         (SELECT coalesce(max(device_seq), 0) FROM pos.sync_ops WHERE device_id = $1) AS last_seq,
         (SELECT coalesce(jsonb_agg(jsonb_build_object(
                   'productId', b.product_id, 'onHandMilli', b.on_hand_milli)), '[]')
          FROM pos.stock_balances b JOIN pos.products p ON p.shop_id = b.shop_id AND p.id = b.product_id
          WHERE b.branch_id = (SELECT branch_id FROM pos.registers WHERE id = $2)
            AND p.archived_at IS NULL
            AND ($3::timestamptz IS NULL OR b.updated_at > $3::timestamptz - interval '${OVERLAP}')
         ) AS balances`,
      [deviceId, registerId, since],
    );
    const row = rows[0];
    return stockPullSchema.parse({
      deviceId,
      serverTime: row?.now.toISOString(),
      lastSeq: Number(row?.last_seq),
      balances: row?.balances,
    });
  });
}
