import type { ShopTransaction } from '../platform/index.ts';

export type Limit = { bucket: Buffer; max: number; seconds: number };

/**
 * นับหนึ่งครั้งแล้วบอกว่ายังไม่เกินเพดานหรือไม่ ช่วงเวลาเริ่มนับจากครั้งแรก
 * แถวถูกล็อกจนจบ transaction จึงนับถูกแม้มีหลายคำขอหรือ API หลายตัวพร้อมกัน
 */
export async function hit(tx: ShopTransaction, { bucket, max, seconds }: Limit): Promise<boolean> {
  return (await count(tx, bucket, seconds)) <= max;
}

export async function count(tx: ShopTransaction, bucket: Buffer, seconds: number): Promise<number> {
  const { rows } = await tx.query<{ hits: number }>(
    `INSERT INTO auth.rate_limits AS r (bucket, hits, expires_at)
     VALUES ($1, 1, now() + make_interval(secs => $2))
     ON CONFLICT (bucket) DO UPDATE SET
       hits = CASE WHEN r.expires_at <= now() THEN 1 ELSE r.hits + 1 END,
       expires_at = CASE WHEN r.expires_at <= now() THEN EXCLUDED.expires_at ELSE r.expires_at END
     RETURNING hits`,
    [bucket, seconds],
  );
  return rows[0]?.hits ?? Number.POSITIVE_INFINITY;
}

/** ดูโดยไม่นับ และกันไม่ให้คำขออื่นที่ใช้ตัวนับเดียวกันผ่านไปพร้อมกัน */
export async function isFull(tx: ShopTransaction, { bucket, max }: Limit): Promise<boolean> {
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended(encode($1, 'hex'), 0))", [bucket]);
  const { rows } = await tx.query(
    'SELECT 1 FROM auth.rate_limits WHERE bucket = $1 AND expires_at > now() AND hits >= $2',
    [bucket, max],
  );
  return rows.length > 0;
}

/**
 * ลบแถวที่หมดอายุโดยข้ามแถวที่คำขออื่นถืออยู่ และทำเป็น transaction ของตัวเอง
 * ถ้าลบขณะถือตัวนับอื่นไว้ คำขอที่มาพร้อมกันจะรอกันเองจนล้มเหลว
 */
export async function deleteExpired(tx: ShopTransaction): Promise<void> {
  await tx.query(
    `DELETE FROM auth.rate_limits WHERE bucket IN (
       SELECT bucket FROM auth.rate_limits WHERE expires_at < now()
       LIMIT 1000 FOR UPDATE SKIP LOCKED)`,
  );
  await tx.query(
    `DELETE FROM auth.otp_challenges WHERE id IN (
       SELECT id FROM auth.otp_challenges WHERE expires_at < now() - interval '1 day'
       LIMIT 1000 FOR UPDATE SKIP LOCKED)`,
  );
  await tx.query(
    `DELETE FROM auth.device_enrollments WHERE code_hash IN (
       SELECT code_hash FROM auth.device_enrollments WHERE expires_at < now()
       LIMIT 1000 FOR UPDATE SKIP LOCKED)`,
  );
  // คำขอกู้ร้านที่ไม่สำเร็จไม่มีเหตุให้เก็บเบอร์ไว้ ทุกคำขอจบหรือหมดอายุก่อน 90 วัน
  await tx.query(
    `UPDATE auth.owner_recoveries SET new_phone_e164 = NULL WHERE id IN (
       SELECT id FROM auth.owner_recoveries
       WHERE new_phone_e164 IS NOT NULL AND outcome IS DISTINCT FROM 'completed'
         AND opened_at < now() - interval '90 days'
       LIMIT 1000 FOR UPDATE SKIP LOCKED)`,
  );
}

export async function clear(tx: ShopTransaction, buckets: Buffer[]): Promise<void> {
  await tx.query('DELETE FROM auth.rate_limits WHERE bucket = ANY($1)', [buckets]);
}
