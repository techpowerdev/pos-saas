import { cashDifference, type ShiftDifferenceReason } from '@pos/core';
import { formatBaht } from '../platform/index.ts';
import type { ShiftReport } from '../sync/index.ts';
import styles from './shift.module.css';

export const REASON_LABELS: Record<ShiftDifferenceReason, string> = {
  wrong_change: 'ทอนผิด',
  unrecorded_payout: 'ลืมบันทึกเงินออก',
  miscount: 'นับผิด',
  unknown: 'ไม่ทราบสาเหตุ',
};
/** ใช้กับข้อมูลจากเซิร์ฟเวอร์ แอปรุ่นเก่าอาจเจอสาเหตุใหม่ */
export const SHIFT_REASON_NAMES: Readonly<Record<string, string>> = REASON_LABELS;

type LineProps = { label: string; value: string; tone?: 'total' | 'bad' };

export const Line = ({ label, value, tone }: LineProps) => (
  <div data-tone={tone}>
    <dt>{label}</dt>
    <dd>{value}</dd>
  </div>
);

/** สีไม่ใช่สิ่งเดียวที่บอก จึงมีคำว่าขาดหรือเกินเสมอ */
export function differenceOf(cash: { countedSatang: number; expectedSatang: number }) {
  const satang = cashDifference(cash);
  const label = satang === 0 ? 'ครบพอดี' : satang < 0 ? 'เงินขาด' : 'เงินเกิน';
  return { satang, label, value: `${satang > 0 ? '+' : ''}${formatBaht(satang)}` };
}

type CashLinesProps = {
  report: ShiftReport;
  countedSatang: number;
  /** ปกติคือยอดเดียวกับในรายงาน */
  expectedSatang: number;
};

export const CashLines = ({ report, countedSatang, expectedSatang }: CashLinesProps) => (
  <dl className={styles.lines}>
    <Line label="เงินทอนตั้งต้น" value={formatBaht(report.openingFloatSatang)} />
    <Line label="ขายเงินสด" value={formatBaht(report.sales.receivedSatang.cash)} />
    {report.cashRefundsSatang > 0 && (
      <Line label="คืนเงินสด" value={formatBaht(-report.cashRefundsSatang)} />
    )}
    {report.cash.payInSatang > 0 && (
      <Line label="เงินเข้า" value={formatBaht(report.cash.payInSatang)} />
    )}
    {report.cash.payOutSatang > 0 && (
      <Line label="เงินออก" value={formatBaht(-report.cash.payOutSatang)} />
    )}
    <Line label="ควรมี" value={formatBaht(expectedSatang)} tone="total" />
    <Line label="นับได้" value={formatBaht(countedSatang)} tone="total" />
  </dl>
);
