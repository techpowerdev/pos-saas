import type { SyncStatus } from './contact.ts';
import type { StorageStatus } from './device.ts';

const MAX_PENDING_MS = 24 * 3_600_000;
/** พอสำหรับบิลหลายพันใบ จึงยังมีเวลาลบไฟล์ก่อนปิดบิลไม่ได้ */
export const MIN_FREE_BYTES = 20 * 1024 * 1024;

export type Attention =
  'pending_too_long' | 'wrong_clock' | 'stuck' | 'previous_refused' | 'storage_low' | 'quarantined';

/** เรื่องที่คนในร้านต้องลงมือเอง ไม่มีข้อไหนขวางการขาย */
export function findAttention(
  status: SyncStatus,
  storage: StorageStatus | null,
  now: number,
): Attention[] {
  const { usageBytes, quotaBytes } = storage ?? {};
  const checks: Record<Attention, boolean> = {
    pending_too_long:
      status.oldestPendingAt !== null && now - status.oldestPendingAt > MAX_PENDING_MS,
    wrong_clock: status.clockSkewMs !== null,
    stuck: status.stuck + status.previous.stuck > 0,
    previous_refused: status.previous.refused > 0,
    storage_low:
      usageBytes !== undefined &&
      quotaBytes !== undefined &&
      quotaBytes - usageBytes < MIN_FREE_BYTES,
    quarantined: status.quarantined > 0,
  };
  return (Object.keys(checks) as Attention[]).filter((name) => checks[name]);
}
