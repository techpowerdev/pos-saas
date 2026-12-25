import { cashDifference } from './shift-cash.ts';
import type { ShiftSummary } from './shift-report-contract.ts';

type Closing = Pick<NonNullable<ShiftSummary['closing']>, 'countedSatang' | 'expectedSatang'>;

/** ยอดในเอกสารปิดกะที่เซิร์ฟเวอร์ยังไม่มี เช่น บิลที่ถูกกัก `0` เมื่อตรงกันหรือยังไม่ปิด */
export const missingFromServer = (shift: {
  serverExpectedSatang: number;
  closing: Pick<Closing, 'expectedSatang'> | null;
}): number => (shift.closing ? shift.closing.expectedSatang - shift.serverExpectedSatang : 0);

/** รวมเงินขาดกับเงินเกินแยกกัน กะที่เกินจึงไม่กลบกะที่ขาด */
export function sumShiftDifferences(shifts: readonly { closing: Closing | null }[]) {
  const totals = { closedCount: 0, shortSatang: 0, overSatang: 0 };
  for (const { closing } of shifts) {
    if (!closing) continue;
    totals.closedCount += 1;
    const difference = cashDifference(closing);
    if (difference < 0) totals.shortSatang -= difference;
    else totals.overSatang += difference;
  }
  return totals;
}
