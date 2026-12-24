import type { PinAttempts } from '../sync/index.ts';

const WRONG_BEFORE_PAUSE = 5;
const PAUSE_MS = 60_000;

export const NO_ATTEMPTS: PinAttempts = { wrong: 0, pausedUntil: 0 };

/** นับว่าผิดไว้ก่อนตรวจ ปิดแอประหว่างตรวจจึงไม่ได้ลองฟรี */
export function countAttempt({ wrong }: PinAttempts, now: number): PinAttempts {
  const next = wrong + 1;
  return { wrong: next, pausedUntil: next % WRONG_BEFORE_PAUSE === 0 ? now + PAUSE_MS : 0 };
}

/** คืนครั้งที่ไม่ได้ตรวจจริง โดยไม่ลบครั้งหรือการพักที่อีกแท็บนับเพิ่มระหว่างรอ */
export function uncountAttempt(latest: PinAttempts, before: PinAttempts, now: number): PinAttempts {
  const mine = countAttempt(before, now);
  if (latest.wrong === mine.wrong && latest.pausedUntil === mine.pausedUntil) return before;
  return { ...latest, wrong: Math.max(latest.wrong - 1, 0) };
}

/** เหลือเวลาพักกี่วินาที ถ้านาฬิกาเครื่องถูกตั้งถอยหลังก็ไม่พักนานเกินหนึ่งนาที */
export function pauseSeconds({ pausedUntil }: PinAttempts, now: number): number {
  return Math.ceil(Math.min(Math.max(pausedUntil - now, 0), PAUSE_MS) / 1000);
}
