import { expect, it } from 'vitest';
import { findTaxProfile, findVatRate, usesVat } from './vat-rate.ts';

const vatRates = [
  { effectiveFrom: '2027-10-01', rateBp: 1000 },
  { effectiveFrom: '1999-04-01', rateBp: 700 },
];
const registered = {
  effectiveFrom: '2027-01-01',
  vatRegistered: true,
  createdAt: '2026-12-20T03:00:00Z',
};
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
  const taxProfiles = [
    registered,
    { ...registered, effectiveFrom: '2027-06-01', vatRegistered: false },
  ];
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
  expect(() => rateAt(at, { taxProfiles: [] })).toThrow(
    expect.objectContaining({ code: 'tax_profile_missing' }),
  );
  expect(() => rateAt(at, { timeZone: 'Asia/Nowhere' })).toThrow(
    expect.objectContaining({ code: 'invalid_time_zone' }),
  );
  expect(() => rateAt(at, { vatRates: [{ effectiveFrom: '1999-04-01', rateBp: 3001 }] })).toThrow(
    expect.objectContaining({ code: 'invalid_rate' }),
  );
});

it.each(['2569-01-01', '2026-00-99', '2026-02-30'])('ไม่รับวันเริ่มใช้ %s', (effectiveFrom) => {
  expect(() =>
    rateAt('2027-02-01T12:00:00+07:00', { taxProfiles: [{ ...registered, effectiveFrom }] }),
  ).toThrow(expect.objectContaining({ code: 'invalid_date' }));
});

it('วันเริ่มใช้ซ้ำกันใช้แถวที่บันทึกล่าสุด ไม่ว่าส่งมาลำดับใด', () => {
  const at = '2027-02-01T12:00:00+07:00';
  // เวลาต่างเขตกัน เทียบตัวอักษรตรง ๆ จะได้ลำดับกลับกัน
  const mistake = { ...registered, vatRegistered: false, createdAt: '2026-12-24T09:00:00+07:00' };
  const fixed = { ...registered, createdAt: '2026-12-24T03:00:00Z' };
  expect(rateAt(at, { taxProfiles: [mistake, fixed] })).toBe(700);
  expect(rateAt(at, { taxProfiles: [fixed, mistake] })).toBe(700);
  expect(() => rateAt(at, { taxProfiles: [fixed, { ...fixed, vatRegistered: false }] })).toThrow(
    expect.objectContaining({ code: 'tax_profile_conflict' }),
  );
});

it('ใช้เขตเวลาของร้าน ไม่ใช่เวลาไทยเสมอ', () => {
  const soldAt = '2026-12-31T16:00:00Z';
  expect(rateAt(soldAt)).toBeNull();
  expect(rateAt(soldAt, { timeZone: 'Asia/Tokyo' })).toBe(700);
});

it('ข้อมูลผู้เสียภาษีของวันที่ขายตรงกับอัตรา และไม่มีแถวของวันนั้นให้หยุด', () => {
  const before = { ...registered, id: 'ก่อนจด', effectiveFrom: '2026-01-01', vatRegistered: false };
  const mistake = { ...registered, id: 'กรอกผิด' };
  const fixed = { ...registered, id: 'แก้แล้ว', createdAt: '2026-12-21T03:00:00Z' };
  const profileAt = (soldAt: string, taxProfiles = [fixed, before, mistake]) =>
    findTaxProfile({ soldAt: new Date(soldAt), timeZone: 'Asia/Bangkok', taxProfiles });
  expect(profileAt('2026-12-31T23:59:59+07:00').id).toBe('ก่อนจด');
  expect(profileAt('2027-01-01T00:00:00+07:00').id).toBe('แก้แล้ว');
  expect(() => profileAt('2026-12-31T12:00:00+07:00', [fixed])).toThrow(
    expect.objectContaining({ code: 'tax_profile_missing' }),
  );
});

it('ใช้ช่อง VAT เมื่อจดอยู่หรือตั้งวันเริ่มจดไว้ ส่วนวันที่ยกเลิกแล้วไม่นับ', () => {
  const row = (effectiveFrom: string, vatRegistered: boolean, createdAt: string) => ({
    ...{ effectiveFrom, vatRegistered, createdAt },
  });
  const plain = row('2026-01-01', false, '2026-01-01T00:00:00Z');
  const start = row('2027-01-01', true, '2026-12-20T00:00:00Z');
  const cancelled = row('2027-01-01', false, '2026-12-21T00:00:00Z');
  const uses = (taxProfiles: ReturnType<typeof row>[], at = '2026-12-25T12:00:00+07:00') =>
    usesVat({ at: new Date(at), timeZone: 'Asia/Bangkok', taxProfiles });
  expect(uses([plain])).toBe(false);
  expect(uses([plain, start])).toBe(true);
  expect(uses([plain, start, cancelled])).toBe(false);
  const stop = row('2027-02-01', false, '2027-01-05T00:00:00Z');
  expect(uses([plain, start, stop], '2027-01-10T12:00:00+07:00')).toBe(true);
  expect(uses([plain, start, stop], '2027-02-01T00:00:00+07:00')).toBe(false);
});
