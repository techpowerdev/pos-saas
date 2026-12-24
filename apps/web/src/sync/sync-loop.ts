import { liveQuery } from 'dexie';
import { noteClock } from './contact.ts';
import type { DeviceDatabase } from './database.ts';
import { markDeviceRevoked, readDeviceAccess } from './device-access.ts';
import { pullAll, pullStock, pushAll } from './exchange.ts';
import { LocalError } from './local-error.ts';
import { countPending } from './operations.ts';
import { repeat } from './repeat.ts';
import { readPullProgress } from './shop-data.ts';

const INTERVAL_MS = 5 * 60_000;

/** ฐานนี้ใช้ต่อไม่ได้แล้ว ลองใหม่ก็ไม่สำเร็จ */
const isOver = (error: unknown) =>
  error instanceof LocalError && ['device_replaced', 'not_enrolled'].includes(error.code);

type SyncOptions = {
  /** เครื่องนี้ถูกถอดแล้วและจดไว้ในเครื่องแล้ว เรียกซ้ำได้ */
  onRevoked: () => void;
};

let current: Record<'sendNow' | 'syncNow', () => Promise<boolean>> | null = null;

/**
 * ส่งและดึงทันที คืนจริงเมื่อสำเร็จทั้งคู่ รอบนั้นเริ่มหลังเรียกเสมอ
 * จึงใช้หลังแก้ข้อมูลร้านเพื่อให้เครื่องนี้ได้ข้อมูลใหม่
 */
export const syncNow = (): Promise<boolean> => current?.syncNow() ?? Promise.resolve(false);

/** ส่งงานที่ค้างทันทีโดยไม่รอการดึง คืนจริงเมื่อส่งสำเร็จ */
export const sendNow = (): Promise<boolean> => current?.sendNow() ?? Promise.resolve(false);

/**
 * ส่งงานและดึงข้อมูลร้านเองตลอดที่เปิดแอป คืนฟังก์ชันสำหรับหยุด
 * สองอย่างแยกกันทั้ง lock และการลองใหม่ การดึงที่ช้าหรือล้มจึงไม่ทำให้บิลต้องรอ
 */
export function startSync(database: DeviceDatabase, { onRevoked }: SyncOptions): () => void {
  const stopWhenOver = (work: (isFull: boolean) => Promise<void>) => async (isFull: boolean) => {
    try {
      await work(isFull);
    } catch (error) {
      if (isOver(error)) stop();
      throw error;
    }
  };
  const noteRevoked = async () => {
    if ((await readDeviceAccess(database)).revoked) return;
    await markDeviceRevoked(database);
    onRevoked();
  };

  /** เปิดแอปแล้วดึงยอดทั้งหมดหนึ่งครั้ง จากนั้นดึงเฉพาะที่เปลี่ยน */
  let hasAllStock = false;
  const pulling = repeat({
    lockName: `pos-sync-pull-${database.name}`,
    intervalMs: INTERVAL_MS,
    work: stopWhenOver(async () => {
      // เครื่องที่ถูกถอดส่งงานค้างได้อย่างเดียว (ADR A4-02) อีกแท็บอาจเป็นคนรู้ก่อน จึงบอกแท็บนี้ด้วย
      if ((await readDeviceAccess(database)).revoked) return onRevoked();
      await pullAll(database, noteRevoked);
      await pullStock(database, !hasAllStock, noteRevoked);
      hasAllStock = true;
    }),
  });
  const pushing = repeat({
    lockName: `pos-sync-push-${database.name}`,
    intervalMs: INTERVAL_MS,
    work: stopWhenOver(async (isFull) => {
      // พื้นที่เต็มจนเขียนไม่ได้ก็ยังต้องส่งบิลออกไป
      await noteClock(database).catch(() => {});
      // อีกแท็บอาจส่งให้แล้วระหว่างรอคิว
      if (!isFull && (await countPending(database)) === 0) return;
      const lastRev = await pushAll(database, noteRevoked);
      if (lastRev > (await readPullProgress(database)).cursor) pulling.soon();
    }),
  });

  const syncAll = async () => {
    const results = await Promise.all([pushing.now(), pulling.now()]);
    return results.every(Boolean);
  };
  const onOnline = () => void syncAll();
  const onVisible = () => {
    if (document.visibilityState === 'visible') void syncAll();
  };
  const newWork = liveQuery(() => database.operations.orderBy('pendingSeq').lastKey()).subscribe({
    next: (last) => {
      if (last !== undefined) pushing.soon();
    },
    // รอบถัดไปยังอ่านคิวเองทุกครั้ง จึงแค่ช้าลง
    error: () => {},
  });

  const handle = { sendNow: pushing.now, syncNow: syncAll };
  const stop = () => {
    if (current === handle) current = null;
    pushing.stop();
    pulling.stop();
    newWork.unsubscribe();
    window.removeEventListener('online', onOnline);
    document.removeEventListener('visibilitychange', onVisible);
  };

  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisible);
  current = handle;
  return stop;
}
