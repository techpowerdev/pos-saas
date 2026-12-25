import type { SalesReport } from '@pos/core';
import { useState } from 'react';
import { Card, formatBaht } from '../platform/index.ts';
import styles from './sales-report.module.css';

type Bar = { key: string; name: string; axis: string; totalSatang: number };

const shortDate = new Intl.DateTimeFormat('th-TH', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const dayName = (date: string) => shortDate.format(new Date(date));
const hourName = (hour: number) => String(hour).padStart(2, '0');

/** หนึ่งวันดูรายชั่วโมง หลายวันดูรายวัน */
export function SalesChart({ report: { days, hours } }: { report: SalesReport }) {
  const isOneDay = days.length === 1;
  const bars: Bar[] = isOneDay
    ? hours.map(({ hour, totalSatang }) => ({
        key: hourName(hour),
        name: `${hourName(hour)}:00-${hourName(hour)}:59`,
        axis: hourName(hour),
        totalSatang,
      }))
    : days.map(({ date, totalSatang }) => ({
        key: date,
        name: dayName(date),
        axis: dayName(date),
        totalSatang,
      }));
  return (
    <Card>
      <div className={styles.section}>
        <h2>{isOneDay ? 'ยอดขายรายชั่วโมง' : 'ยอดขายรายวัน'}</h2>
        <Bars bars={bars} labelCount={isOneDay ? 6 : 4} />
      </div>
    </Card>
  );
}

function Bars({ bars, labelCount }: { bars: Bar[]; labelCount: number }) {
  const [pointed, setPointed] = useState<string | null>(null);
  const most = Math.max(...bars.map(({ totalSatang }) => totalSatang));
  const peak = bars.find(({ totalSatang }) => totalSatang === most);
  const shown = bars.find(({ key }) => key === pointed) ?? peak;
  // ป้ายหนึ่งอันครอบหลายแท่ง ตัวหนังสือจึงไม่ทับกันแม้มี 92 วัน
  const step = Math.ceil(bars.length / labelCount);
  const labels = bars.filter((_, index) => index % step === 0 && index + step <= bars.length);
  return (
    <div>
      <p className={styles.readout} aria-hidden="true">
        {shown?.name}
        {shown === peak && ' สูงสุด'} <strong>{formatBaht(shown?.totalSatang ?? 0)}</strong>
      </p>
      <ul
        className={styles.bars}
        onPointerLeave={({ pointerType }) => {
          // บนจอสัมผัส การยกนิ้วนับเป็นการออก ยอดของแท่งที่แตะต้องค้างไว้ให้อ่าน
          if (pointerType === 'mouse') setPointed(null);
        }}
      >
        {bars.map(({ key, name, totalSatang }) => (
          <li
            key={key}
            data-shown={key === shown?.key ? '' : undefined}
            onPointerEnter={() => setPointed(key)}
          >
            <span className={styles.srOnly}>
              {name} {formatBaht(totalSatang)} บาท
            </span>
            {totalSatang > 0 && (
              <span className={styles.bar} style={{ height: `${(totalSatang / most) * 100}%` }} />
            )}
          </li>
        ))}
      </ul>
      <div
        className={styles.axis}
        data-spread={step === 1 ? '' : undefined}
        style={{ gridTemplateColumns: `repeat(${bars.length}, minmax(0, 1fr))` }}
        aria-hidden="true"
      >
        {labels.map(({ key, axis }) => (
          <span key={key} style={{ gridColumn: `span ${step}` }}>
            {axis}
          </span>
        ))}
      </div>
    </div>
  );
}

/** อยู่ท้ายหน้า เพราะยาวได้ถึง 92 แถว */
export function DayTable({ days }: Pick<SalesReport, 'days'>) {
  return (
    <Card>
      <div className={styles.section}>
        <h2>ยอดแต่ละวัน</h2>
        <table className={styles.days}>
          <thead>
            <tr>
              <th scope="col">วันที่</th>
              <th scope="col">บิล</th>
              <th scope="col">ยอดขาย</th>
            </tr>
          </thead>
          <tbody>
            {days.toReversed().map(({ date, billCount, totalSatang, refundSatang }) => (
              <tr key={date}>
                <th scope="row">{dayName(date)}</th>
                <td>{billCount.toLocaleString('en')}</td>
                <td>
                  {formatBaht(totalSatang)}
                  {/* อยู่ใต้ยอดขาย เพราะจอ 360 px ไม่พอสำหรับช่องที่สี่ */}
                  {refundSatang > 0 && (
                    <span className={styles.refund}>คืน {formatBaht(-refundSatang)}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
