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

type Elapsed = Pick<SyncRecord, 'offlineMs' | 'seenAt'>;

/** ช่วงที่นาฬิกาถอยหลังนับเป็นศูนย์ จึงหมุนย้อนเพื่อลดวันไม่ได้ */
const sinceSeen = ({ seenAt }: Pick<SyncRecord, 'seenAt'>, now: number) =>
  Math.max(0, now - seenAt);

export const offlineMs = (record: Elapsed, now: number): number =>
  record.offlineMs + sinceSeen(record, now);

/** เวลาเซิร์ฟเวอร์โดยประมาณ นาฬิกาเครื่องที่ตั้งผิดจึงไม่มีผล `undefined` คือยังไม่รู้ */
export const serverMs = (
  record: Pick<SyncRecord, 'seenAt' | 'serverMs'>,
  now: number,
): number | undefined =>
  record.serverMs === undefined ? undefined : record.serverMs + sinceSeen(record, now);

export function offlineState(record: Elapsed, now: number): OfflineState {
  const days = Math.floor(offlineMs(record, now) / DAY_MS);
  let level: OfflineState['level'] = 'ok';
  if (days >= BLOCKED_DAYS) level = 'blocked';
  else if (days >= WARNING_DAYS) level = 'warning';
  return { level, days, daysLeft: Math.max(0, BLOCKED_DAYS - days) };
}
