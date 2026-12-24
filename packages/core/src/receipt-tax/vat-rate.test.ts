import { expect, it } from 'vitest';
import { findVatRate } from './vat-rate.ts';

const vatRates = [
  { effectiveFrom: '2027-10-01', rateBp: 1000 },
  { effectiveFrom: '1999-04-01', rateBp: 700 },
];
const registered = { effectiveFrom: '2027-01-01', vatRegistered: true };
const rateAt = (soldAt: string, more: Partial<Parameters<typeof findVatRate>[0]> = {}) =>
  findVatRate({
    soldAt: new Date(soldAt),
    timeZone: 'Asia/Bangkok',
    taxProfiles: [registered],
    vatRates,
    ...more,
  });

it('เริ่มคิด VAT ตั้งแต่เที่ยงคืนของวันเริ่มจดตามเวลาไทย', () => {
  expect(rateAt('2026-12-31T23:59:59+07:00')).toBeNull();
  expect(rateAt('2027-01-01T00:00:00+07:00')).toBe(700);
});

it('อัตราเปลี่ยนตามวันที่ในปฏิทิน แม้ร้านยังไม่ตัดวัน', () => {
  expect(rateAt('2027-09-30T23:59:59+07:00')).toBe(700);
  expect(rateAt('2027-10-01T00:30:00+07:00')).toBe(1000);
});

it('เลิกจด VAT แล้วไม่มี VAT', () => {
  const taxProfiles = [registered, { effectiveFrom: '2027-06-01', vatRegistered: false }];
  expect(rateAt('2027-06-01T12:00:00+07:00', { taxProfiles })).toBeNull();
  expect(rateAt('2027-05-31T12:00:00+07:00', { taxProfiles })).toBe(700);
});

it('ไม่เดาอัตราเมื่อข้อมูลขาดหรือผิด', () => {
  const at = '2027-02-01T12:00:00+07:00';
  expect(() => rateAt(at, { vatRates: [] })).toThrow(
    expect.objectContaining({ code: 'vat_rate_missing' }),
  );
  expect(() => rateAt(at, { vatRates: [{ effectiveFrom: '1/4/1999', rateBp: 700 }] })).toThrow(
    expect.objectContaining({ code: 'invalid_date' }),
  );
  expect(() => rateAt('ไม่ใช่วันที่')).toThrow(expect.objectContaining({ code: 'invalid_date' }));
  expect(rateAt(at, { taxProfiles: [], vatRates: [] })).toBeNull();
});
