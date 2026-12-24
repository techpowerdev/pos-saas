import { describe, expect, it } from 'vitest';
import { countAttempt, NO_ATTEMPTS, pauseSeconds, uncountAttempt } from './pin-attempts.ts';

const now = 1_800_000_000_000;
const wrongTimes = (times: number) =>
  Array.from({ length: times }).reduce(
    (attempts: typeof NO_ATTEMPTS) => countAttempt(attempts, now),
    NO_ATTEMPTS,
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

  it('คืนครั้งที่ไม่ได้ตรวจ โดยไม่ลบสิ่งที่อีกแท็บนับ', () => {
    const before = wrongTimes(4);
    const counted = countAttempt(before, now);
    expect(uncountAttempt(counted, before, now)).toEqual(before);

    // อีกแท็บใส่ผิดต่อจนครบและกำลังพัก
    const paused = wrongTimes(5);
    expect(pauseSeconds(uncountAttempt(paused, NO_ATTEMPTS, now), now)).toBe(60);
    // อีกแท็บใส่ถูกและเริ่มนับใหม่แล้ว
    expect(uncountAttempt(NO_ATTEMPTS, before, now)).toEqual(NO_ATTEMPTS);
  });
});
