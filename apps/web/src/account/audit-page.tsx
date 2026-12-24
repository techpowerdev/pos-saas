import type { AuditLog, AuditQuery, AuditTopic, ListedStaff } from '@pos/core';
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, Card, formatBaht, Notice } from '../platform/index.ts';
import styles from './account.module.css';
import { ApiError, api, messageOf } from './api.ts';
import { describeEntry } from './audit-text.ts';
import { dayText, entryTimeText } from './texts.ts';

const TOPIC_NAMES: Record<AuditTopic, string> = {
  money: 'เงินและส่วนลด',
  catalog: 'สินค้า',
  people: 'พนักงานและเครื่อง',
  shop: 'ร้าน',
};

const PERIODS = {
  today: { label: 'วันนี้', range: () => ({ from: dayText() }) },
  yesterday: { label: 'เมื่อวาน', range: () => ({ from: dayText(1), to: dayText(1) }) },
  week: { label: '7 วัน', range: () => ({ from: dayText(6) }) },
  month: { label: '30 วัน', range: () => ({ from: dayText(29) }) },
} satisfies Record<string, { label: string; range: () => Pick<AuditQuery, 'from' | 'to'> }>;
type Period = keyof typeof PERIODS;

type Loaded = { entries: AuditLog[]; nextCursor: string | null };
type AuditPageProps = { staff: ListedStaff[]; onBack: () => void; onEnded: () => void };

/** ใครทำอะไร เมื่อไร และใครอนุมัติ ดูได้เฉพาะตอนมีเน็ต */
export function AuditPage({ staff, onBack, onEnded }: AuditPageProps) {
  const [period, setPeriod] = useState<Period>('today');
  // คิดช่วงวันครั้งเดียวตอนเลือก การดูต่อหลังเที่ยงคืนจึงไม่ข้ามรายการ
  const [filter, setFilter] = useState<AuditQuery>(PERIODS.today.range);
  const { loaded, loading, error, loadMore, reload } = useAuditLogs(filter, onEnded);
  const choose = (change: Partial<AuditQuery>) => setFilter((now) => ({ ...now, ...change }));

  return (
    <>
      <h1>ประวัติการทำงาน</h1>
      <div className={styles.filters}>
        <Select
          label="วันที่"
          value={period}
          onChange={(value) => {
            const chosen = value as Period;
            setPeriod(chosen);
            choose({ to: undefined, ...PERIODS[chosen].range() });
          }}
        >
          {Object.entries(PERIODS).map(([value, { label }]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
        <Select
          label="คน"
          value={filter.staffId ?? ''}
          onChange={(value) => choose({ staffId: value || undefined })}
        >
          <option value="">ทุกคน</option>
          {staff.map(({ id, name, archived }) => (
            <option key={id} value={id}>
              {archived ? `${name} (เลิกใช้แล้ว)` : name}
            </option>
          ))}
        </Select>
        <Select
          label="เรื่อง"
          value={filter.topic ?? ''}
          onChange={(value) => choose({ topic: (value as AuditTopic) || undefined })}
        >
          <option value="">ทุกเรื่อง</option>
          {Object.entries(TOPIC_NAMES).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </Select>
      </div>
      {loaded && loaded.entries.length > 0 && <Entries entries={loaded.entries} />}
      {loaded?.entries.length === 0 && <p>ไม่มีประวัติในช่วงที่เลือก</p>}
      <p role="status">{loading && 'กำลังโหลด'}</p>
      {error && (
        <>
          <Notice tone="error">{error}</Notice>
          <Button onClick={loaded ? loadMore : reload}>ลองใหม่</Button>
        </>
      )}
      {!error && loaded?.nextCursor && (
        <Button disabled={loading} onClick={loadMore}>
          ดูเพิ่ม
        </Button>
      )}
      <p className={styles.detail}>แก้หรือลบประวัติไม่ได้ เรื่องที่ทำตอนไม่มีเน็ตจะขึ้นหลังเครื่องส่งข้อมูลแล้ว</p>
      <Button onClick={onBack}>กลับไปหน้าพนักงาน</Button>
    </>
  );
}

function useAuditLogs(filter: AuditQuery, onEnded: () => void) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const ended = useRef(onEnded);
  useEffect(() => {
    ended.current = onEnded;
  });

  const load = useCallback(
    async (before: Loaded | null) => {
      const mine = ++latest.current;
      setLoaded(before);
      setLoading(true);
      setError(null);
      try {
        const page = await api.auditLogs({ ...filter, cursor: before?.nextCursor ?? undefined });
        // เลือกตัวกรองใหม่หรือออกจากหน้านี้ระหว่างรอแล้ว
        if (mine !== latest.current) return;
        setLoaded({ ...page, entries: [...(before?.entries ?? []), ...page.entries] });
      } catch (caught) {
        if (mine !== latest.current) return;
        const code = caught instanceof ApiError ? caught.code : null;
        if (code === 'owner_required' || code === 'device_revoked') ended.current();
        else if (code === 'offline') setError('ดูประวัติได้เมื่อมีเน็ต กรุณาตรวจอินเทอร์เน็ตแล้วลองใหม่');
        else setError(messageOf(caught));
      }
      setLoading(false);
    },
    [filter],
  );
  useEffect(() => {
    load(null);
    return () => {
      latest.current += 1;
    };
  }, [load]);

  return { loaded, loading, error, loadMore: () => load(loaded), reload: () => load(null) };
}

type SelectProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
};

function Select({ label, value, onChange, children }: SelectProps) {
  const id = useId();
  return (
    <div className={styles.select}>
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        {children}
      </select>
    </div>
  );
}

/** ตารางบนจอกว้าง และเรียงลงเป็นรายการบนมือถือ */
function Entries({ entries }: { entries: AuditLog[] }) {
  return (
    <Card>
      <table className={styles.audit}>
        <thead>
          <tr>
            <th scope="col">เวลา</th>
            <th scope="col">ใคร</th>
            <th scope="col">ทำอะไร</th>
            <th scope="col">อนุมัติโดย</th>
            <th scope="col">จำนวนเงิน (บาท)</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => {
            const { what, approver, approvalMissing, amountSatang, receivedAt } =
              describeEntry(entry);
            return (
              <tr key={entry.id}>
                <td>
                  {entryTimeText(entry.occurredAt)}
                  {receivedAt && (
                    <span className={styles.received}>ได้รับ {entryTimeText(receivedAt)}</span>
                  )}
                </td>
                <td>{entry.actor?.name ?? 'ไม่ทราบ'}</td>
                <td>{what}</td>
                <td
                  data-label={approver ? 'อนุมัติโดย' : ''}
                  data-missing={approvalMissing ? '' : undefined}
                >
                  {approver ?? (approvalMissing ? 'ไม่มีผู้อนุมัติ' : 'ไม่ต้องอนุมัติ')}
                </td>
                <td data-label="จำนวนเงิน">
                  {amountSatang !== undefined && formatBaht(amountSatang)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}
