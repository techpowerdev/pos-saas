import {
  missingFromServer,
  type ShiftList,
  type ShiftSummary,
  sumShiftDifferences,
} from '@pos/core';
import { Card, formatBaht, Notice } from '../platform/index.ts';
import { timeText } from '../sync/index.ts';
import { Line } from './cash-lines.tsx';
import { shiftReasonText } from './reason-names.ts';
import styles from './shift.module.css';
import { countedText, resultText, shiftTimeText } from './shift-text.ts';

type ShiftListBodyProps = {
  list: ShiftList;
  onOpen: (shiftId: string, tap: MouseEvent) => void;
};

export function ShiftListBody({ list, onOpen }: ShiftListBodyProps) {
  const { shifts, openBefore, futureShifts, readAt } = list;
  const totals = sumShiftDifferences(shifts);
  return (
    <div className={styles.side}>
      {openBefore.oldestOpenedAt && (
        <Notice>
          มีกะที่ยังไม่ปิดจากก่อนช่วงนี้ {openBefore.count.toLocaleString('en')} กะ
          {openBefore.count > 1 ? ' เก่าสุดเปิดเมื่อ ' : ' เปิดเมื่อ '}
          {timeText(openBefore.oldestOpenedAt, readAt)}
        </Notice>
      )}
      {futureShifts.firstOpenedAt && (
        <Notice>
          มีกะที่ลงวันที่เปิดไว้ในอนาคต {futureShifts.count.toLocaleString('en')} กะ
          {futureShifts.count > 1 ? ' เริ่มที่ ' : ' คือ '}
          {timeText(futureShifts.firstOpenedAt, readAt)} นาฬิกาของเครื่องขายอาจเคยตั้งผิด กด “เลือกวัน”
          เพื่อดูกะนี้
        </Notice>
      )}
      {shifts.length === 0 ? (
        <Card>ไม่มีกะที่เปิดในช่วงนี้</Card>
      ) : (
        <>
          <Card>
            <dl className={styles.lines}>
              <Line label="กะที่ปิดแล้ว" value={`${totals.closedCount.toLocaleString('en')} กะ`} />
              <Line
                label="เงินขาดรวม"
                value={formatBaht(totals.shortSatang)}
                tone={totals.shortSatang > 0 ? 'bad' : 'total'}
              />
              <Line label="เงินเกินรวม" value={formatBaht(totals.overSatang)} tone="total" />
            </dl>
          </Card>
          <Card>
            <ul className={styles.shifts} aria-label="กะ">
              {shifts.map((shift) => (
                <ShiftRow
                  key={shift.id}
                  shift={shift}
                  readAt={readAt}
                  onOpen={(tap) => onOpen(shift.id, tap)}
                />
              ))}
            </ul>
          </Card>
        </>
      )}
      <p className={styles.detail}>กะอยู่ในวันที่เปิด ยอดของกะที่ข้ามวันจึงอาจไม่เท่ายอดขายของวันนั้น</p>
    </div>
  );
}

type ShiftRowProps = { shift: ShiftSummary; readAt: string; onOpen: (tap: MouseEvent) => void };

function ShiftRow({ shift, readAt, onOpen }: ShiftRowProps) {
  const { closing, registerName, openedByName } = shift;
  const result = resultText(closing);
  const notes = [
    countedText(closing),
    shiftReasonText(closing?.reason ?? null),
    missingFromServer(shift) !== 0 && 'ยอดไม่ตรงกับบิลที่เซิร์ฟเวอร์มี',
  ];
  return (
    <li>
      <button type="button" onClick={({ nativeEvent }) => onOpen(nativeEvent)}>
        <span>
          <strong>{shiftTimeText(shift, readAt)}</strong>
          <small>
            {registerName} {closing ? `ปิดโดย ${closing.closedByName}` : `เปิดโดย ${openedByName}`}
          </small>
          {notes.map((note) => note && <small key={note}>{note}</small>)}
        </span>
        <strong data-tone={result.tone}>{result.text}</strong>
      </button>
    </li>
  );
}
