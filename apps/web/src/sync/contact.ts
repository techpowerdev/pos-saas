import type { DeviceDatabase, PreviousQueues, SyncRecord } from './database.ts';
import { withLocalErrors } from './local-error.ts';
import { type OfflineState, offlineMs, offlineState, serverMs } from './offline-days.ts';

export type { OfflineState } from './offline-days.ts';

const MAX_CLOCK_SKEW_MS = 5 * 60_000;

/** การจับคู่ต้องคุยกับเซิร์ฟเวอร์ เครื่องที่ยังไม่มีบันทึกจึงเริ่มนับจากตอนนี้ */
const newRecord = (now: number): SyncRecord => ({
  contactAt: now,
  offlineMs: 0,
  seenAt: now,
  clockSkewMs: 0,
  quarantined: 0,
  stuck: 0,
});

/** ย้ายจุดเริ่มนับเวลามาที่ตอนนี้โดยไม่ลืมเวลาที่ผ่านไปแล้ว */
export function countUntil(record: SyncRecord, now: number): SyncRecord {
  const server = serverMs(record, now);
  return {
    ...record,
    offlineMs: offlineMs(record, now),
    seenAt: now,
    ...(server !== undefined && { serverMs: server }),
  };
}

export const readRecord = async (database: DeviceDatabase, now: number): Promise<SyncRecord> =>
  (await database.readState('sync')) ?? newRecord(now);

/** บวกเวลาที่ผ่านไปตั้งแต่ครั้งก่อน */
export function noteClock(database: DeviceDatabase): Promise<void> {
  return withLocalErrors(() =>
    database.transaction('rw', database.state, async () => {
      await database.requireActiveDevice();
      const now = Date.now();
      await database.writeState('sync', countUntil(await readRecord(database, now), now));
    }),
  );
}

export type SyncStatus = {
  /** งานที่ยังไม่ส่ง รวมงานใน `stuck` */
  pending: number;
  /** เวลาที่เกิดของงานเก่าสุดที่ยังไม่ส่ง (มิลลิวินาที) */
  oldestPendingAt: number | null;
  /** งานที่เซิร์ฟเวอร์ไม่รับคำขอ ลองใหม่เองเรื่อย ๆ แต่ควรให้คนดู */
  stuck: number;
  /** งานที่ถึงเซิร์ฟเวอร์แล้วแต่ตรวจไม่ผ่าน และเจ้าของยังไม่ได้จัดการ */
  quarantined: number;
  /** ครั้งล่าสุดที่เซิร์ฟเวอร์ตอบ (มิลลิวินาที) */
  contactAt: number;
  /** นาฬิกาเครื่องเร็วกว่าเซิร์ฟเวอร์เท่าไร `null` คือคลาดไม่เกิน 5 นาที */
  clockSkewMs: number | null;
  offline: OfflineState;
  /** งานค้างจากการจับคู่ครั้งก่อน ไม่รวมใน `pending` */
  previous: PreviousQueues;
};

/** นาฬิกาเครื่องช้ากว่าเซิร์ฟเวอร์เกิน 5 นาที ไม่มี `serverTime` ใช้ที่วัดได้ตอนติดต่อครั้งล่าสุด */
export async function isClockSlow(
  database: DeviceDatabase,
  serverTime: string | null,
): Promise<boolean> {
  if (serverTime !== null) return Date.now() < Date.parse(serverTime) - MAX_CLOCK_SKEW_MS;
  return ((await readSyncStatus(database)).clockSkewMs ?? 0) < 0;
}

/** สถานะการส่งจากข้อมูลในเครื่อง ไม่ถามเซิร์ฟเวอร์ */
export function readSyncStatus(database: DeviceDatabase): Promise<SyncStatus> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, database.operations, async () => {
      await database.requireDevice();
      const now = Date.now();
      const record = await readRecord(database, now);
      const { stuck, quarantined, contactAt, clockSkewMs } = record;
      const oldest = await database.operations.orderBy('pendingSeq').first();
      return {
        pending: await database.operations.orderBy('pendingSeq').count(),
        oldestPendingAt: oldest ? Date.parse(oldest.occurredAt) : null,
        stuck,
        quarantined,
        contactAt,
        clockSkewMs: Math.abs(clockSkewMs) > MAX_CLOCK_SKEW_MS ? clockSkewMs : null,
        offline: offlineState(record, now),
        previous: (await database.readState('previous')) ?? {
          waiting: 0,
          refused: 0,
          otherShop: 0,
        },
      };
    }),
  );
}
