import { retryDelayMs } from './retry-delay.ts';

type RepeatOptions = {
  /** ชื่อ lock ของเบราว์เซอร์ หลายแท็บจึงทำทีละแท็บ */
  lockName: string;
  /** ทำเต็มรอบทุกช่วงเวลานี้แม้ไม่มีใครสั่ง ถามใหม่ทุกครั้งที่จบรอบ */
  intervalMs: () => number;
  /** รอลองใหม่นานที่สุดเท่านี้ */
  longestRetryMs?: number;
  /** `isFull` เป็นเท็จเมื่อแค่มีงานใหม่ โยนข้อผิดพลาดเมื่อต้องลองใหม่ */
  work: (isFull: boolean) => Promise<void>;
};

export type Repeating = {
  /** ทำโดยเร็ว แต่ถ้ากำลังรอลองใหม่อยู่จะรอให้ครบก่อน */
  soon: () => void;
  /** ทำเต็มรอบทันที คืนจริงเมื่อสำเร็จ รอบนั้นเริ่มหลังเรียกเสมอ */
  now: () => Promise<boolean>;
  stop: () => void;
};

/** ทำงานหนึ่งอย่างซ้ำไปเรื่อย ๆ ล้มแล้วรอนานขึ้นทีละเท่าตัว เริ่มรอบแรกทันที */
export function repeat({ lockName, intervalMs, longestRetryMs, work }: RepeatOptions): Repeating {
  const stopping = new AbortController();
  const { signal } = stopping;
  let waiters: ((succeeded: boolean) => void)[] = [];
  let isUrgent = true;
  let isWanted = false;
  let failures = 0;
  let nextFullAt = 0;
  let wake = () => {};

  const isDue = () =>
    signal.aborted || isUrgent || (isWanted && failures === 0) || performance.now() >= nextFullAt;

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

  const runOnce = async () => {
    const asked = waiters;
    waiters = [];
    const isFull = isUrgent || performance.now() >= nextFullAt;
    isUrgent = false;
    isWanted = false;
    let succeeded = false;
    try {
      await work(isFull);
      succeeded = true;
      failures = 0;
      if (isFull) nextFullAt = performance.now() + intervalMs();
    } catch {
      failures += 1;
      nextFullAt = performance.now() + retryDelayMs(failures, Math.random(), longestRetryMs);
    }
    for (const done of asked) done(succeeded);
  };

  const run = async () => {
    while (!signal.aborted) {
      await waitUntilDue();
      if (signal.aborted) return;
      await navigator.locks.request(lockName, { signal }, runOnce).catch(() => {});
    }
  };
  void run();

  return {
    soon: () => {
      isWanted = true;
      wake();
    },
    now: () =>
      new Promise((resolve) => {
        if (signal.aborted) return resolve(false);
        waiters.push(resolve);
        isUrgent = true;
        wake();
      }),
    stop: () => {
      stopping.abort();
      for (const done of waiters) done(false);
      waiters = [];
      wake();
    },
  };
}
