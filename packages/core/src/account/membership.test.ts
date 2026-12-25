import { describe, expect, it } from 'vitest';
import { addDays, type MembershipLength, membershipPeriod, membershipState } from './membership.ts';

const month: MembershipLength = { months: 1 };
const year: MembershipLength = { months: 12 };

describe('วันหมดอายุใหม่', () => {
  // ตารางเดียวกับ spec F4
  it.each([
    [1, '2027-01-23', '2027-01-18', month, '2027-02-23'],
    [2, '2027-01-23', '2027-01-28', month, '2027-02-23'],
    [3, '2027-01-23', '2027-01-30', month, '2027-02-23'],
    [4, '2027-01-23', '2027-01-31', month, '2027-02-28'],
    [5, '2027-01-31', '2027-01-31', month, '2027-02-28'],
    [6, '2027-02-28', '2027-02-28', month, '2027-03-31'],
    [7, '2027-01-23', '2027-01-18', year, '2028-01-23'],
    [8, null, '2027-01-10', month, '2027-02-09'],
  ])('ตัวอย่างที่ %i', (_, paidUntil, paidOn, length, expected) => {
    const entitlement = paidUntil === null ? null : { paidUntil, graceDays: 7 };
    expect(membershipPeriod({ entitlement, paidOn, length }).to).toBe(expected);
  });

  it.each([
    ['2027-12-31', month, '2028-01-31'],
    ['2028-01-29', month, '2028-02-29'],
    ['2028-01-31', month, '2028-02-29'],
    ['2028-02-28', year, '2029-02-28'],
    ['2027-11-30', { months: 3 }, '2028-02-29'],
  ])('ข้ามปีและปีอธิกสุรทิน จ่ายถึง %s', (paidUntil, length, expected) => {
    const entitlement = { paidUntil, graceDays: 7 };
    expect(membershipPeriod({ entitlement, paidOn: paidUntil, length }).to).toBe(expected);
  });

  it('วันฟรีนับรวมวันเริ่ม', () => {
    const paidOn = '2027-03-01';
    const length = { days: 3 };
    expect(membershipPeriod({ entitlement: null, paidOn, length })).toEqual({
      from: '2027-03-01',
      to: '2027-03-03',
    });
    const entitlement = { paidUntil: '2027-02-28', graceDays: 7 };
    expect(membershipPeriod({ entitlement, paidOn, length })).toEqual({
      from: '2027-03-01',
      to: '2027-03-03',
    });
  });

  it('ต่ออายุรายเดือนติดกันสิบปี ช่วงต่อกันพอดีและไม่มีช่วงใดสั้นกว่าเดือนกุมภาพันธ์', () => {
    for (let start = 0; start < 366; start += 1) {
      let entitlement = { paidUntil: addDays('2027-01-01', start), graceDays: 7 };
      for (let turn = 0; turn < 120; turn += 1) {
        const paidOn = entitlement.paidUntil;
        const { from, to } = membershipPeriod({ entitlement, paidOn, length: month });
        const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
        expect(from).toBe(addDays(paidOn, 1));
        expect(days).toBeGreaterThanOrEqual(28);
        expect(days).toBeLessThanOrEqual(31);
        entitlement = { paidUntil: to, graceDays: 7 };
      }
    }
  });
});

describe('สถานะของวันนี้', () => {
  const entitlement = { paidUntil: '2027-01-23', graceDays: 7 };
  it.each([
    ['2027-01-22', 'active', 1],
    ['2027-01-23', 'active', 0],
    ['2027-01-24', 'grace', -1],
    ['2027-01-30', 'grace', -7],
    ['2027-01-31', 'blocked', -8],
  ])('%s เป็น %s', (today, status, daysLeft) => {
    expect(membershipState(entitlement, today)).toEqual({
      status,
      daysLeft,
      lastSaleDate: '2027-01-30',
    });
  });

  it('ไม่มีช่วงผ่อนผัน วันถัดจากวันสุดท้ายหยุดทันที', () => {
    const strict = { paidUntil: '2027-01-23', graceDays: 0 };
    expect(membershipState(strict, '2027-01-23').status).toBe('active');
    expect(membershipState(strict, '2027-01-24').status).toBe('blocked');
  });
});
