import type { MissingRange } from '@pos/core';
import type { Database } from '../platform/index.ts';
import type { Sender } from './handler.ts';

/** ขาดเป็นช่องมากกว่านี้ถือว่าขาดทั้งหมดหลังช่องสุดท้าย งานที่มีอยู่แล้วส่งซ้ำได้ */
const MAX_RANGES = 1000;

/**
 * ลำดับที่เซิร์ฟเวอร์ไม่มี ถ้างานล่าสุดที่เคยตอบรับหายไปแล้ว `null` คือไม่มีอะไรหาย (ADR A11-01)
 * ต้องเรียกก่อนรับงานในคำขอ ไม่งั้นงานใหม่จะบังส่วนที่หาย
 */
export async function findLostOperations(
  database: Database,
  { shopId, deviceId }: Sender,
  lastSavedOpId: string,
): Promise<MissingRange[] | null> {
  return database.withShop(shopId, async (tx) => {
    const { rows: known } = await tx.query(
      `SELECT 1 FROM pos.sync_ops WHERE shop_id = $1 AND op_id = $3 AND device_id = $2
       UNION ALL
       SELECT 1 FROM pos.sync_conflicts WHERE shop_id = $1 AND device_id = $2 AND op_id = $3
       LIMIT 1`,
      [shopId, deviceId, lastSavedOpId],
    );
    if (known.length > 0) return null;
    // งานที่ย้ายมาจาก sync_conflicts มีลำดับติดลบ ไม่ใช่ลำดับของเครื่อง
    const { rows } = await tx.query<{ from: number; to: number | null }>(
      `SELECT before + 1 AS "from", seq - 1 AS "to" FROM (
         SELECT device_seq::float8 AS seq,
           lag(device_seq, 1, 0::bigint) OVER (ORDER BY device_seq)::float8 AS before
         FROM pos.sync_ops WHERE shop_id = $1 AND device_id = $2 AND device_seq > 0
         UNION ALL
         SELECT NULL, coalesce(max(device_seq), 0)::float8
         FROM pos.sync_ops WHERE shop_id = $1 AND device_id = $2 AND device_seq > 0
       ) gap
       WHERE seq IS NULL OR seq > before + 1
       ORDER BY before LIMIT ${MAX_RANGES}`,
      [shopId, deviceId],
    );
    const last = rows.at(-1);
    return last ? [...rows.slice(0, -1), { from: last.from, to: null }] : null;
  });
}
