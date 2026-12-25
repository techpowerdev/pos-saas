import {
  countDays,
  MAX_REPORT_DAYS,
  type ReportPeriod,
  type ReportRange,
  rangeProblem,
  type SalesReport,
  type SalesReportQuery,
  salesReportSchema,
} from '@pos/core';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Button, Card, ChoiceGroup, Notice, TextField } from '../platform/index.ts';
import { type OwnerConnection, timeText } from '../sync/index.ts';
import { DayTable, SalesChart } from './sales-chart.tsx';
import styles from './sales-report.module.css';
import { Completeness, MethodAmounts, TopProducts, Totals } from './sales-report-parts.tsx';

type Choice = ReportPeriod | 'custom';
const CHOICES: { value: Choice; label: string }[] = [
  { value: 'today', label: 'วันนี้' },
  { value: 'yesterday', label: 'เมื่อวาน' },
  { value: 'last_7_days', label: '7 วัน' },
  { value: 'this_month', label: 'เดือนนี้' },
  { value: 'custom', label: 'เลือกวัน' },
];

const rangeFormat = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeZone: 'UTC' });
const rangeText = ({ from, to }: ReportRange) =>
  rangeFormat.formatRange(new Date(from), new Date(to));

/** ยอดขายของร้าน ดูได้เฉพาะเจ้าของตอนมีเน็ต และไม่เก็บไว้ในเครื่อง */
export function SalesReportPage({ connection }: { connection: OwnerConnection }) {
  const [choice, setChoice] = useState<Choice>('today');
  /** `null` คือกำลังเลือกวันเอง */
  const [query, setQuery] = useState<SalesReportQuery | null>({ period: 'today' });
  const [range, setRange] = useState<ReportRange>({ from: '', to: '' });
  const { report, error, reload } = useSalesReport(connection, query);

  const choose = (next: Choice) => {
    setChoice(next);
    if (next !== 'custom') return setQuery({ period: next });
    if (report) setRange({ from: report.from, to: report.to });
    setQuery(null);
  };

  return (
    <div className={styles.page}>
      <h1>รายงานยอดขาย</h1>
      <ChoiceGroup label="ช่วงเวลา" hideLabel options={CHOICES} value={choice} onChange={choose} />
      {!query && (
        <RangeForm
          initial={range}
          onSubmit={(next) => {
            setRange(next);
            setQuery(next);
          }}
        />
      )}
      <p role="status" className={styles.status}>
        {query && !report && !error && 'กำลังโหลด'}
      </p>
      {error && (
        <>
          {error.isOffline ? (
            <Notice icon="cloud">
              <strong>ดูรายงานได้เมื่อมีเน็ต</strong>
              <p>บิลที่ขายไว้ยังอยู่ในเครื่องครบ ตรวจอินเทอร์เน็ตแล้วลองใหม่</p>
            </Notice>
          ) : (
            <Notice tone="error">{error.message}</Notice>
          )}
          <Button onClick={reload}>ลองใหม่</Button>
        </>
      )}
      {report && (
        <>
          <div className={styles.head}>
            <div>
              <h2>{rangeText(report)}</h2>
              <p className={styles.detail}>ข้อมูลถึง {timeText(report.readAt, report.readAt)}</p>
            </div>
            <Button onClick={reload}>อัปเดตยอด</Button>
            {choice === 'custom' && <Button onClick={() => choose('custom')}>เปลี่ยนช่วงวันที่</Button>}
          </div>
          <Completeness report={report} />
          <div className={styles.cards}>
            <Totals report={report} />
            {report.billCount > 0 && (
              <>
                <SalesChart report={report} />
                <MethodAmounts
                  title="วิธีรับเงิน"
                  rows={report.payments}
                  note="พร้อมเพย์ โอน และบัตร คนขายเป็นผู้ยืนยันว่าเงินเข้า"
                />
              </>
            )}
            <MethodAmounts
              title="คืนเงินทางไหน"
              rows={report.refunds.methods}
              note="บิลเดิมอาจขายก่อนช่วงนี้"
            />
            {report.billCount > 0 && <TopProducts products={report.topProducts} />}
          </div>
          {(report.billCount > 0 || report.refunds.count > 0) && report.days.length > 1 && (
            <DayTable days={report.days} />
          )}
        </>
      )}
    </div>
  );
}

type RangeFormProps = { initial: ReportRange; onSubmit: (range: ReportRange) => void };

function RangeForm({ initial, onSubmit }: RangeFormProps) {
  const [range, setRange] = useState(initial);
  const [isChecked, setIsChecked] = useState(false);
  const problem = rangeProblem(range);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (problem) setIsChecked(true);
    else onSubmit(range);
  };
  return (
    <Card>
      <form className={styles.form} noValidate onSubmit={submit}>
        <h2>เลือกช่วงวันที่</h2>
        <div className={styles.dates}>
          <TextField
            type="date"
            label="ตั้งแต่"
            value={range.from}
            onChange={({ target }) => setRange((now) => ({ ...now, from: target.value }))}
          />
          <TextField
            type="date"
            label="ถึง"
            value={range.to}
            onChange={({ target }) => setRange((now) => ({ ...now, to: target.value }))}
          />
        </div>
        {isChecked && problem && <Notice tone="error">{problem}</Notice>}
        {!problem && (
          <p>
            {rangeText(range)} รวม {countDays(range)} วัน
          </p>
        )}
        <p className={styles.detail}>เลือกได้ครั้งละไม่เกิน {MAX_REPORT_DAYS} วัน</p>
        <Button type="submit" variant="next">
          ดูรายงาน
        </Button>
      </form>
    </Card>
  );
}

type Loaded = {
  report: SalesReport | null;
  error: { isOffline: boolean; message: string } | null;
  /** คำขอที่ได้ผลนี้มา */
  query: SalesReportQuery | null;
};
const NOTHING: Loaded = { report: null, error: null, query: null };

/** เอายอดเดิมออกก่อนโหลดเสมอ ยอดเก่าจึงไม่ถูกอ่านเป็นยอดของช่วงใหม่ */
function useSalesReport(connection: OwnerConnection, query: SalesReportQuery | null) {
  const [loaded, setLoaded] = useState(NOTHING);
  const latest = useRef(0);
  const load = useCallback(async () => {
    const mine = ++latest.current;
    setLoaded(NOTHING);
    if (!query) return;
    let next: Loaded;
    try {
      const url = `/v1/reports/sales?${new URLSearchParams(query)}`;
      next = {
        report: await connection.request(salesReportSchema, 'GET', url),
        error: null,
        query,
      };
    } catch (error) {
      const isOffline = error instanceof Error && 'code' in error && error.code === 'offline';
      next = {
        report: null,
        error: { isOffline, message: connection.messageOf(error) },
        query,
      };
    }
    // เลือกช่วงใหม่หรือออกจากหน้านี้ระหว่างรอแล้ว
    if (mine === latest.current) setLoaded(next);
  }, [connection, query]);
  useEffect(() => {
    load();
    return () => {
      latest.current += 1;
    };
  }, [load]);
  // ไม่รอให้ effect ล้างค่า เพราะจอจะวาดยอดเดิมคู่กับช่วงใหม่ก่อนหนึ่งครั้ง
  const { report, error } = loaded.query === query ? loaded : NOTHING;
  return { report, error, reload: load };
}
