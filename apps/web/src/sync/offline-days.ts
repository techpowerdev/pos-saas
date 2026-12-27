import type { SyncRecord } from './database.ts';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WARNING_DAYS = 1;
/** ไม่ได้ติดต่อเซิร์ฟเวอร์ครบเท่านี้แล้วเปิดบิลใหม่ไม่ได้ */
export const OFFLINE_LIMIT_DAYS = 2;

export type OfflineState = {
  /** `warning` คือใกล้ครบ และ `blocked` คือเปิดบิลใหม่ไม่ได้จนกว่าจะต่อเน็ต */
  level: 'ok' | 'warning' | 'blocked';
  /** จำนวนวันเต็มที่ไม่ได้ติดต่อเซิร์ฟเวอร์ */
  days: number;
  /** ปัดขึ้น จึงเป็นศูนย์เมื่อครบกำหนดแล้วเท่านั้น */
  hoursLeft: number;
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
  const elapsedMs = offlineMs(record, now);
  const days = Math.floor(elapsedMs / DAY_MS);
  const leftMs = OFFLINE_LIMIT_DAYS * DAY_MS - elapsedMs;
  let level: OfflineState['level'] = 'ok';
  if (days >= OFFLINE_LIMIT_DAYS) level = 'blocked';
  else if (days >= WARNING_DAYS) level = 'warning';
  return { level, days, hoursLeft: Math.max(0, Math.ceil(leftMs / HOUR_MS)) };
}
