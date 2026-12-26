import { AppError, type Database } from '../platform/index.ts';
import type { Sender } from './handler.ts';

/**
 * เจ้าของคิวที่คำขอนี้ส่งมา คือเครื่องที่ล็อกอิน หรือเครื่องที่เบราว์เซอร์นี้เคยเป็นในร้านเดียวกัน (ADR E3-01)
 * ไม่ใช่ทั้งสองอย่างจะไม่รับ ไม่งั้นบิลของเครื่องหนึ่งจะไปอยู่ในชื่ออีกเครื่อง
 */
export async function findQueueOwner(
  database: Database,
  sender: Sender,
  deviceId: string,
): Promise<Sender> {
  if (deviceId === sender.deviceId) return sender;
  const { shopId } = sender;
  const { rows } = await database.withShop(shopId, (tx) =>
    tx.query<{ register_id: string }>(
      `WITH RECURSIVE earlier AS (
         SELECT previous_device_id AS id FROM pos.devices WHERE shop_id = $1 AND id = $2
         UNION
         SELECT d.previous_device_id FROM earlier e
         JOIN pos.devices d ON d.shop_id = $1 AND d.id = e.id
       )
       SELECT d.register_id FROM earlier e JOIN pos.devices d ON d.shop_id = $1 AND d.id = e.id
       WHERE d.id = $3 AND d.revoked_at IS NOT NULL`,
      [shopId, sender.deviceId, deviceId],
    ),
  );
  const row = rows[0];
  if (!row) {
    throw new AppError(409, 'wrong_device', 'เครื่องนี้ถูกเปลี่ยนการจับคู่แล้ว กรุณาเปิดแอปใหม่');
  }
  return { shopId, deviceId, registerId: row.register_id };
}
