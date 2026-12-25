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

type DrawerAmounts = {
  openingFloatSatang: number;
  cashSalesSatang: number;
  cashRefundsSatang: number;
  payInSatang: number;
  payOutSatang: number;
};

/** ที่มาของยอดที่ควรมีในลิ้นชัก */
export const DrawerLines = ({ amounts }: { amounts: DrawerAmounts }) => (
  <>
    <Line label="เงินทอนตั้งต้น" value={formatBaht(amounts.openingFloatSatang)} />
    <Line label="ขายเงินสด" value={formatBaht(amounts.cashSalesSatang)} />
    {amounts.cashRefundsSatang > 0 && (
      <Line label="คืนเงินสด" value={formatBaht(-amounts.cashRefundsSatang)} />
    )}
    {amounts.payInSatang > 0 && <Line label="เงินเข้า" value={formatBaht(amounts.payInSatang)} />}
    {amounts.payOutSatang > 0 && <Line label="เงินออก" value={formatBaht(-amounts.payOutSatang)} />}
  </>
);

type CashLinesProps = {
  report: ShiftReport;
  countedSatang: number;
  /** ปกติคือยอดเดียวกับในรายงาน */
  expectedSatang: number;
};

export const CashLines = ({ report, countedSatang, expectedSatang }: CashLinesProps) => (
  <dl className={styles.lines}>
    <DrawerLines
      amounts={{
        openingFloatSatang: report.openingFloatSatang,
        cashSalesSatang: report.sales.receivedSatang.cash,
        cashRefundsSatang: report.cashRefundsSatang,
        ...report.cash,
      }}
    />
    <Line label="ควรมี" value={formatBaht(expectedSatang)} tone="total" />
    <Line label="นับได้" value={formatBaht(countedSatang)} tone="total" />
  </dl>
);
