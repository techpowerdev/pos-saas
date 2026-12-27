import { REVOKED_GRACE_DAYS } from '../account/index.ts';
import { AppError, type Database } from '../platform/index.ts';
import type { Sender } from './handler.ts';

/** ร้านที่ขายหนักมากส่งราว 22 MB ต่อวัน */
const MAX_DAILY_BYTES = 100_000_000;
/** รวมทั้งช่วงหลังถูกถอด ต้องพอสำหรับบิลที่ค้างอยู่ก่อนถูกถอด */
const MAX_REVOKED_BYTES = 400_000_000;
const MAX_REVOKED_OPERATIONS = 10_000;

/** แถวและดัชนีของงานหนึ่งใช้พื้นที่แม้เนื้อหาว่าง */
const ROW_BYTES = 500;
export const receivedBytes = (payload: string): number => Buffer.byteLength(payload) + ROW_BYTES;

/**
 * ตรวจก่อนรับทั้งคำขอ บิลที่ยังไม่ได้รับอยู่ในเครื่องต่อ จึงไม่หาย (spec A10)
 * คำขอที่กำลังทำอยู่พร้อมกันยังไม่ถูกนับ จึงเกินเพดานได้เท่าขนาดของคำขอเหล่านั้น
 */
export async function requireRoom(
  database: Database,
  { shopId, deviceId }: Sender,
  onLimited: () => void,
): Promise<void> {
  const { rows } = await database.withShop(shopId, (tx) =>
    tx.query<{ is_revoked: boolean; is_recent: boolean; operations: number; bytes: number }>(
      `SELECT d.revoked_at IS NOT NULL AS is_revoked,
         d.revoked_at IS NULL OR d.revoked_at > now() - make_interval(days => $3) AS is_recent,
         r.operations::float8 AS operations, r.bytes::float8 AS bytes
       FROM pos.devices d CROSS JOIN LATERAL (
         SELECT count(*) AS operations, coalesce(sum(received_bytes), 0) AS bytes FROM (
           SELECT received_bytes FROM pos.sync_ops
           WHERE shop_id = $1 AND device_id = $2
             AND received_at > coalesce(d.revoked_at, now() - interval '1 day')
           UNION ALL
           SELECT received_bytes FROM pos.sync_conflicts
           WHERE shop_id = $1 AND device_id = $2
             AND received_at > coalesce(d.revoked_at, now() - interval '1 day')
         ) received
       ) r
       WHERE d.shop_id = $1 AND d.id = $2`,
      [shopId, deviceId, REVOKED_GRACE_DAYS],
    ),
  );
  const row = rows[0];
  if (row && !row.is_revoked) {
    if (row.bytes < MAX_DAILY_BYTES) return;
    onLimited();
    throw new AppError(
      429,
      'send_limit',
      'เครื่องนี้ส่งข้อมูลมากเกินไปใน 24 ชั่วโมง บิลยังอยู่ในเครื่องและจะส่งต่อเอง',
    );
  }
  const isFull =
    row && (row.operations >= MAX_REVOKED_OPERATIONS || row.bytes >= MAX_REVOKED_BYTES);
  if (row?.is_recent && !isFull) return;
  if (isFull) onLimited();
  throw new AppError(401, 'device_revoked', 'เครื่องนี้ถูกถอดออกจากร้านแล้ว กรุณาติดต่อเจ้าของร้าน');
}
