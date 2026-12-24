import type { DeviceDatabase, SyncRecord } from './database.ts';
import { withLocalErrors } from './local-error.ts';
import { type OfflineState, offlineState } from './offline-days.ts';

export type { OfflineState } from './offline-days.ts';

const MAX_CLOCK_SKEW_MS = 5 * 60_000;

/** การจับคู่ต้องคุยกับเซิร์ฟเวอร์ เครื่องที่ยังไม่มีบันทึกจึงเริ่มนับจากตอนนี้ */
const newRecord = (now: number): SyncRecord => ({
  contactAt: now,
  latestAt: now,
  clockSkewMs: 0,
  quarantined: 0,
  stuck: 0,
});

export const readRecord = async (database: DeviceDatabase, now: number): Promise<SyncRecord> =>
  (await database.readState('sync')) ?? newRecord(now);

/** จำเวลาล่าสุดที่เครื่องเห็น */
export function noteClock(database: DeviceDatabase): Promise<void> {
  return withLocalErrors(() =>
    database.transaction('rw', database.state, async () => {
      await database.requireActiveDevice();
      const now = Date.now();
      const record = await readRecord(database, now);
      await database.writeState('sync', { ...record, latestAt: Math.max(record.latestAt, now) });
    }),
  );
}

export type SyncStatus = {
  /** งานที่ยังไม่ส่ง รวมงานใน `stuck` */
  pending: number;
  /** งานที่เซิร์ฟเวอร์ไม่รับคำขอ ลองใหม่เองเรื่อย ๆ แต่ควรให้คนดู */
  stuck: number;
  /** งานที่ถึงเซิร์ฟเวอร์แล้วแต่ตรวจไม่ผ่าน นับตั้งแต่จับคู่ */
  quarantined: number;
  /** ครั้งล่าสุดที่เซิร์ฟเวอร์ตอบ (มิลลิวินาที) */
  contactAt: number;
  /** นาฬิกาเครื่องเร็วกว่าเซิร์ฟเวอร์เท่าไร `null` คือคลาดไม่เกิน 5 นาที */
  clockSkewMs: number | null;
  offline: OfflineState;
};

/** สถานะการส่งจากข้อมูลในเครื่อง ไม่ถามเซิร์ฟเวอร์ */
export function readSyncStatus(database: DeviceDatabase): Promise<SyncStatus> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, database.operations, async () => {
      await database.requireDevice();
      const now = Date.now();
      const record = await readRecord(database, now);
      const { stuck, quarantined, contactAt, clockSkewMs } = record;
      return {
        pending: await database.operations.orderBy('pendingSeq').count(),
        stuck,
        quarantined,
        contactAt,
        clockSkewMs: Math.abs(clockSkewMs) > MAX_CLOCK_SKEW_MS ? clockSkewMs : null,
        offline: offlineState(record, now),
      };
    }),
  );
}
