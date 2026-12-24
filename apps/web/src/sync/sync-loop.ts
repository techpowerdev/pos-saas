import { liveQuery } from 'dexie';
import { noteClock } from './contact.ts';
import type { DeviceDatabase } from './database.ts';
import { markDeviceRevoked, readDeviceAccess } from './device-access.ts';
import { pullAll, pushAll } from './exchange.ts';
import { LocalError } from './local-error.ts';
import { countPending } from './operations.ts';
import { retryDelayMs } from './retry-delay.ts';
import { readPullProgress } from './shop-data.ts';

const PULL_INTERVAL_MS = 5 * 60_000;

/** ฐานนี้ใช้ต่อไม่ได้แล้ว ลองใหม่ก็ไม่สำเร็จ */
const isOver = (error: unknown) =>
  error instanceof LocalError && ['device_replaced', 'not_enrolled'].includes(error.code);

type Waiter = (succeeded: boolean) => void;
type SyncOptions = {
  /** เซิร์ฟเวอร์บอกว่าเครื่องนี้ถูกถอดแล้ว บันทึกไว้ในเครื่องให้แล้ว */
  onRevoked: () => void;
};

let current: { syncNow: () => Promise<boolean> } | null = null;

/**
 * ส่งและดึงทันที คืนจริงเมื่อทั้งรอบสำเร็จ รอบนั้นเริ่มหลังเรียกเสมอ
 * จึงใช้หลังแก้ข้อมูลร้านเพื่อให้เครื่องนี้ได้ข้อมูลใหม่
 */
export const syncNow = (): Promise<boolean> => current?.syncNow() ?? Promise.resolve(false);

/** ส่งงานและดึงข้อมูลร้านเองตลอดที่เปิดแอป คืนฟังก์ชันสำหรับหยุด เปิดหลายแท็บก็ทำทีละแท็บ */
export function startSync(database: DeviceDatabase, { onRevoked }: SyncOptions): () => void {
  const stopping = new AbortController();
  const { signal } = stopping;
  let waiters: Waiter[] = [];
  /** มีคนสั่งหรือเพิ่งต่อเน็ต ไม่ต้องรอให้ครบเวลาลองใหม่ */
  let isUrgent = true;
  let hasNewWork = false;
  /** ดึงไม่สำเร็จต้องไม่ทำให้บิลใหม่ต้องรอ */
  let pushWorks = true;
  let failures = 0;
  /** ถึงเวลานี้แล้วส่งและดึงเต็มรอบ */
  let nextFullAt = 0;
  let wake = () => {};

  const syncSoon = () => {
    isUrgent = true;
    wake();
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') syncSoon();
  };
  const newWork = liveQuery(() => database.operations.orderBy('pendingSeq').lastKey()).subscribe({
    next: (last) => {
      if (last === undefined) return;
      // แยกจากการบันทึกบิล บิลจึงไม่ล้มเพราะเรื่องนี้
      void noteClock(database).catch(() => {});
      hasNewWork = true;
      wake();
    },
    // รอบถัดไปยังอ่านคิวเองทุกครั้ง จึงแค่ช้าลง
    error: () => {},
  });

  const isDue = () =>
    isUrgent || (hasNewWork && pushWorks) || performance.now() >= nextFullAt || signal.aborted;
  const waitUntilDue = async () => {
    while (!isDue()) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, nextFullAt - performance.now());
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  };

  const noteRevoked = async () => {
    await markDeviceRevoked(database);
    onRevoked();
  };
  const exchange = async (isFull: boolean) => {
    const { revoked } = await readDeviceAccess(database);
    pushWorks = false;
    const lastRev = await pushAll(database, noteRevoked);
    pushWorks = true;
    // เครื่องที่ถูกถอดส่งงานค้างได้อย่างเดียว (ADR A4-02)
    if (revoked) return;
    const hasNewData = lastRev > (await readPullProgress(database)).cursor;
    if (isFull || (hasNewData && failures === 0)) await pullAll(database, noteRevoked);
  };

  const runOnce = async (): Promise<void> => {
    const asked = waiters;
    waiters = [];
    const isFull = isUrgent || performance.now() >= nextFullAt;
    isUrgent = false;
    hasNewWork = false;
    let succeeded = false;
    try {
      await noteClock(database);
      // อีกแท็บอาจส่งให้แล้วระหว่างรอคิว
      if (isFull || (await countPending(database)) > 0) await exchange(isFull);
      succeeded = true;
      if (isFull) {
        failures = 0;
        nextFullAt = performance.now() + PULL_INTERVAL_MS;
      }
    } catch (error) {
      failures += 1;
      nextFullAt = performance.now() + retryDelayMs(failures, Math.random());
      if (isOver(error)) stop();
    } finally {
      for (const done of asked) done(succeeded);
    }
  };

  const run = async () => {
    while (!signal.aborted) {
      await waitUntilDue();
      if (signal.aborted) return;
      await navigator.locks
        .request(`pos-sync-${database.name}`, { signal }, runOnce)
        .catch(() => {});
    }
  };

  const handle = {
    syncNow: () =>
      new Promise<boolean>((resolve) => {
        waiters.push(resolve);
        syncSoon();
      }),
  };
  const stop = () => {
    if (signal.aborted) return;
    stopping.abort();
    if (current === handle) current = null;
    newWork.unsubscribe();
    window.removeEventListener('online', syncSoon);
    document.removeEventListener('visibilitychange', onVisible);
    for (const done of waiters) done(false);
    waiters = [];
    wake();
  };

  window.addEventListener('online', syncSoon);
  document.addEventListener('visibilitychange', onVisible);
  current = handle;
  void run();
  return stop;
}
