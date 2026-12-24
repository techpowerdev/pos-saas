import { describe, expect, it } from 'vitest';
import { countAttempt, noAttempts, pauseSeconds, readPinAttempts } from './pin-attempts.ts';

const now = 1_800_000_000_000;
const wrongTimes = (times: number) =>
  Array.from({ length: times }).reduce(
    (attempts: typeof noAttempts) => countAttempt(attempts, now),
    noAttempts,
  );

describe('ใส่ PIN ผิดในเครื่อง', () => {
  it('ผิด 4 ครั้งยังลองได้ ครั้งที่ 5 พัก 1 นาที', () => {
    expect(pauseSeconds(wrongTimes(4), now)).toBe(0);
    expect(pauseSeconds(wrongTimes(5), now)).toBe(60);
    expect(pauseSeconds(wrongTimes(5), now + 59_001)).toBe(1);
    expect(pauseSeconds(wrongTimes(5), now + 60_000)).toBe(0);
  });

  it('พักครบแล้วผิดอีก 5 ครั้งต้องพักอีก', () => {
    expect(pauseSeconds(wrongTimes(9), now)).toBe(0);
    expect(pauseSeconds(wrongTimes(10), now)).toBe(60);
  });

  it('ตั้งนาฬิกาถอยหลังแล้วไม่ถูกพักนานเกิน 1 นาที', () => {
    expect(pauseSeconds(wrongTimes(5), now - 86_400_000)).toBe(60);
  });

  it('ข้อมูลที่เก็บไว้เสียถือว่ายังไม่เคยผิด', () => {
    for (const value of [undefined, null, 'x', {}, { wrong: '5', pausedUntil: null }]) {
      expect(readPinAttempts(value)).toEqual(noAttempts);
    }
    expect(readPinAttempts(wrongTimes(5))).toEqual(wrongTimes(5));
  });
});
