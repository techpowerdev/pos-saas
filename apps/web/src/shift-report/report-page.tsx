import {
  countDays,
  MAX_REPORT_DAYS,
  type ReportPeriod,
  type ReportRange,
  rangeProblem,
  type SalesReportQuery,
  salesReportSchema,
  shiftListSchema,
} from '@pos/core';
import { type FormEvent, useLayoutEffect, useRef, useState } from 'react';
import {
  Button,
  Card,
  ChoiceGroup,
  ignoreRepeatTap,
  Notice,
  TextField,
} from '../platform/index.ts';
import { type OwnerConnection, timeText } from '../sync/index.ts';
import { ExportPanel } from './export-panel.tsx';
import { ReportStatus } from './report-status.tsx';
import styles from './sales-report.module.css';
import { SalesReportBody } from './sales-report-body.tsx';
import { ShiftDetailPage } from './shift-detail-page.tsx';
import { ShiftListBody } from './shift-list-body.tsx';
import { useExport } from './use-export.ts';
import { useReport } from './use-report.ts';

type View = 'sales' | 'shifts';
const VIEWS: { value: View; label: string }[] = [
  { value: 'sales', label: 'ยอดขาย' },
  { value: 'shifts', label: 'กะ' },
];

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

/** รายงานของร้าน ดูได้เฉพาะเจ้าของตอนมีเน็ต และไม่เก็บไว้ในเครื่อง */
export function ReportPage({ connection }: { connection: OwnerConnection }) {
  const [view, setView] = useState<View>('sales');
  const [choice, setChoice] = useState<Choice>('today');
  /** `null` คือกำลังเลือกวันเอง */
  const [query, setQuery] = useState<SalesReportQuery | null>({ period: 'today' });
  const [range, setRange] = useState<ReportRange>({ from: '', to: '' });
  const [openShiftId, setOpenShiftId] = useState<string | null>(null);
  const pathFor = (wanted: View, path: string) => (query && view === wanted ? path : null);
  const sales = useReport(connection, {
    schema: salesReportSchema,
    path: pathFor('sales', '/v1/reports/sales'),
    query,
  });
  const shifts = useReport(connection, {
    schema: shiftListSchema,
    path: pathFor('shifts', '/v1/reports/shifts'),
    query,
  });
  const shown = view === 'sales' ? sales : shifts;
  const { report, reload } = shown;
  const exporting = useExport(connection, query);
  const refresh = () => {
    exporting.discard();
    reload();
  };
  const changeView = (next: View) => {
    // สลับหน้าแล้วยอดโหลดใหม่ แต่ไฟล์ที่กำลังทำเพิ่งเริ่ม จึงให้ทำต่อ
    if (next !== view && exporting.state.name !== 'working') exporting.discard();
    setView(next);
  };

  /** กลับจากกะแล้วเห็นแถวเดิม รายการยังอยู่จึงไม่ต้องโหลดใหม่ */
  const listScroll = useRef(0);
  useLayoutEffect(() => {
    window.scrollTo(0, openShiftId ? 0 : listScroll.current);
  }, [openShiftId]);
  const showShift = (id: string | null, tap: MouseEvent) => {
    if (tap.detail > 0) ignoreRepeatTap(tap);
    if (id) listScroll.current = window.scrollY;
    setOpenShiftId(id);
  };

  const choose = (next: Choice) => {
    setChoice(next);
    if (next !== 'custom') return setQuery({ period: next });
    if (report) setRange({ from: report.from, to: report.to });
    setQuery(null);
  };

  if (openShiftId) {
    return (
      <ShiftDetailPage
        connection={connection}
        shiftId={openShiftId}
        onBack={(tap) => showShift(null, tap)}
      />
    );
  }
  return (
    <div className={styles.page}>
      <h1>รายงาน</h1>
      <ChoiceGroup label="รายงาน" hideLabel options={VIEWS} value={view} onChange={changeView} />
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
      <ReportStatus loaded={shown} isWaiting={query !== null} />
      {report && (
        <div className={styles.head}>
          <div>
            <h2>{rangeText(report)}</h2>
            <p className={styles.detail}>ข้อมูลถึง {timeText(report.readAt, report.readAt)}</p>
          </div>
          <Button onClick={refresh}>อัปเดตยอด</Button>
          {choice === 'custom' && <Button onClick={() => choose('custom')}>เปลี่ยนช่วงวันที่</Button>}
        </div>
      )}
      {report && (
        <ExportPanel
          state={exporting.state}
          range={{ from: report.from, to: report.to }}
          onStart={exporting.start}
          onShare={exporting.share}
        />
      )}
      {sales.report && <SalesReportBody report={sales.report} />}
      {shifts.report && <ShiftListBody list={shifts.report} onOpen={showShift} />}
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
