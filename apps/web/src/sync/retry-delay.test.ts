import { expect, it } from 'vitest';
import { retryDelayMs } from './retry-delay.ts';

it('รอนานขึ้นทีละเท่าตัวจนถึง 5 นาที', () => {
  const seconds = Array.from({ length: 10 }, (_, index) => retryDelayMs(index + 1, 0) / 1000);
  expect(seconds).toEqual([2, 4, 8, 16, 32, 64, 128, 256, 300, 300]);
  expect(retryDelayMs(10_000, 0)).toBe(300_000);
});

it('บวกเวลาสุ่มไม่เกินครึ่ง', () => {
  expect(retryDelayMs(1, 0.5)).toBe(2500);
  expect(retryDelayMs(1, 1)).toBe(3000);
  expect(retryDelayMs(20, 0.5)).toBe(375_000);
});

it('งานที่รอนานไม่ได้กำหนดเวลานานสุดเองได้', () => {
  expect([3, 4, 5, 50].map((failures) => retryDelayMs(failures, 0, 15_000))).toEqual([
    8000, 15_000, 15_000, 15_000,
  ]);
});
