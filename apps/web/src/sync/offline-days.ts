import type { SyncRecord } from './database.ts';

const DAY_MS = 86_400_000;
const WARNING_DAYS = 11;
const BLOCKED_DAYS = 14;

export type OfflineState = {
  /** `warning` คือใกล้ครบ และ `blocked` คือเปิดบิลใหม่ไม่ได้จนกว่าจะต่อเน็ต */
  level: 'ok' | 'warning' | 'blocked';
  /** จำนวนวันเต็มที่ไม่ได้ติดต่อเซิร์ฟเวอร์ */
  days: number;
  daysLeft: number;
};

/** หมุนนาฬิกาย้อนไม่ช่วย เพราะนับจากเวลาล่าสุดที่เครื่องเคยเห็น */
export function offlineState(
  record: Pick<SyncRecord, 'contactAt' | 'latestAt'> | undefined,
  now: number,
): OfflineState {
  const elapsedMs = record ? Math.max(now, record.latestAt) - record.contactAt : 0;
  const days = Math.max(0, Math.floor(elapsedMs / DAY_MS));
  let level: OfflineState['level'] = 'ok';
  if (days >= BLOCKED_DAYS) level = 'blocked';
  else if (days >= WARNING_DAYS) level = 'warning';
  return { level, days, daysLeft: Math.max(0, BLOCKED_DAYS - days) };
}
