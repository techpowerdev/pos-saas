import { describe, expect, it } from 'vitest';
import { expectedCash } from './shift-cash.ts';
import { missingFromServer, sumShiftDifferences } from './shift-report.ts';

/** ยอดตั้งต้นของตารางตัวอย่างใน spec E1 */
const serverExpectedSatang = expectedCash({
  openingFloatSatang: 100_000,
  cashSalesSatang: 27_000,
  cashRefundsSatang: 6500,
  payInSatang: 10_000,
  payOutSatang: 20_000,
});
const closing = (countedSatang: number, expectedSatang = serverExpectedSatang) => ({
  countedSatang,
  expectedSatang,
});

describe('ตารางตัวอย่างกะใน spec E1', () => {
  it('ควรมี 1,105.00 และตรงกับเอกสารปิดกะ', () => {
    expect(serverExpectedSatang).toBe(110_500);
    expect(missingFromServer({ serverExpectedSatang, closing: closing(110_500) })).toBe(0);
  });
  it('บิลที่ถูกกัก 50.00 คือส่วนที่เซิร์ฟเวอร์ยังไม่มี', () => {
    const shift = { serverExpectedSatang, closing: closing(115_500, 115_500) };
    expect(missingFromServer(shift)).toBe(5000);
  });
  it('กะที่ยังไม่ปิดไม่มีส่วนต่าง', () => {
    expect(missingFromServer({ serverExpectedSatang, closing: null })).toBe(0);
  });
});

it('รวมเงินขาดกับเงินเกินแยกกัน และไม่นับกะที่ยังไม่ปิด', () => {
  const shifts = [closing(108_500), closing(111_000), closing(110_500), closing(110_000)];
  expect(
    sumShiftDifferences([...shifts.map((each) => ({ closing: each })), { closing: null }]),
  ).toEqual({ closedCount: 4, shortSatang: 2500, overSatang: 500 });
  expect(sumShiftDifferences([])).toEqual({ closedCount: 0, shortSatang: 0, overSatang: 0 });
});
