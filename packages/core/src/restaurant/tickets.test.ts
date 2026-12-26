import { expect, it } from 'vitest';
import { unpaidMilli } from './index.ts';

const amounts = (orderedMilli: number, cancelledMilli: number, settledMilli: number) => ({
  orderedMilli,
  cancelledMilli,
  settledMilli,
});

it.each([
  ['ยังไม่จ่าย', amounts(3000, 0, 0), 3000],
  ['ยกเลิกบางส่วน', amounts(3000, 1000, 0), 2000],
  ['จ่ายครบหลังยกเลิกบางส่วน', amounts(3000, 1000, 2000), 0],
  ['สองเครื่องยกเลิกของเดียวกัน', amounts(1000, 2000, 0), 0],
  ['ยกเลิกหลังจ่ายแล้ว', amounts(1000, 1000, 1000), 0],
  ['คิดเงินซ้ำ', amounts(1000, 0, 2000), 0],
  ['ของที่ชั่ง', amounts(1255, 0, 1000), 255],
])('จำนวนที่ยังไม่จ่าย: %s', (_name, given, expected) => {
  expect(unpaidMilli(given)).toBe(expected);
});
