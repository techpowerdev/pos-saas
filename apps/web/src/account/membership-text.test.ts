import { membershipState } from '@pos/core';
import { expect, it } from 'vitest';
import { entitlementText, fromTimeInput, paymentText, toTimeInput } from './membership-text.ts';

const stateOn = (today: string, plan = 'month') => {
  const paid = { paidUntil: '2027-01-23', graceDays: 7 };
  return entitlementText({ plan, ...paid, ...membershipState(paid, today) });
};

it('บอกสถานะตามวัน รวมวันสุดท้ายของแต่ละช่วง', () => {
  expect(stateOn('2027-01-18')).toEqual({
    title: 'ใช้ได้ถึง 23 ม.ค. 2570',
    detail: 'เหลืออีก 5 วัน',
    isEnded: false,
  });
  expect(stateOn('2027-01-18', 'trial').title).toBe('ทดลองใช้ได้ถึง 23 ม.ค. 2570');
  expect(stateOn('2027-01-23').detail).toBe('วันนี้เป็นวันสุดท้าย');
  expect(stateOn('2027-01-30')).toEqual({
    title: 'หมดอายุเมื่อ 23 ม.ค. 2570',
    detail: 'ขายต่อได้ถึง 30 ม.ค. 2570',
    isEnded: true,
  });
  expect(stateOn('2027-01-31').detail).toBe('ครบช่วงขายต่อเมื่อ 30 ม.ค. 2570');
  expect(entitlementText(null).detail).toBe('ใช้ได้ไม่จำกัด');
});

it('ช่องวันเวลาเป็นเวลาไทย', () => {
  expect(toTimeInput(Date.parse('2027-01-18T18:15:40Z'))).toBe('2027-01-19T01:15');
  expect(fromTimeInput('2027-01-19T01:15')).toBe('2027-01-18T18:15:00.000Z');
  expect(fromTimeInput('')).toBeNull();
});

it('ชื่อการจ่าย', () => {
  expect(paymentText({ plan: 'year', method: 'cash' })).toBe('เงินสด 1 ปี');
  expect(paymentText({ plan: 'free', method: 'free' })).toBe('เพิ่มวันฟรี');
});
