import {
  missingFromServer,
  type ShiftDetail,
  type ShiftSummary,
  shiftDetailSchema,
} from '@pos/core';
import { Card, formatBaht, IconButton, Notice } from '../platform/index.ts';
import { type OwnerConnection, timeText } from '../sync/index.ts';
import { DrawerLines, Line } from './cash-lines.tsx';
import { shiftReasonText } from './reason-names.ts';
import { ReportStatus } from './report-status.tsx';
import styles from './shift.module.css';
import { MovementsCard, RefundsCard, SalesCard } from './shift-cards.tsx';
import { countedText, resultText, shiftTimeText } from './shift-text.ts';
import { useReport } from './use-report.ts';

type ShiftDetailPageProps = {
  connection: OwnerConnection;
  shiftId: string;
  onBack: (tap: MouseEvent) => void;
};

/** กะหนึ่งกะจากข้อมูลบนเซิร์ฟเวอร์ อ่านใหม่ทุกครั้งที่เปิด */
export function ShiftDetailPage({ connection, shiftId, onBack }: ShiftDetailPageProps) {
  const loaded = useReport(connection, {
    schema: shiftDetailSchema,
    path: `/v1/reports/shifts/${shiftId}`,
  });
  const detail = loaded.report;
  return (
    <div className={styles.page}>
      <div className={styles.heading}>
        <IconButton
          icon="back"
          label="กลับไปรายการกะ"
          onClick={({ nativeEvent }) => onBack(nativeEvent)}
        />
        <div>
          <h1>{detail ? `กะ ${shiftTimeText(detail.shift, detail.readAt)}` : 'กะ'}</h1>
          {detail && <People {...detail} />}
        </div>
      </div>
      <ReportStatus loaded={loaded} isWaiting />
      {detail && <DetailCards {...detail} />}
    </div>
  );
}

function People({ shift, readAt }: ShiftDetail) {
  const { registerName, openedByName, closing } = shift;
  const people = !closing
    ? `เปิดโดย ${openedByName}`
    : closing.closedByName === openedByName
      ? `เปิดและปิดโดย ${openedByName}`
      : `เปิดโดย ${openedByName} ปิดโดย ${closing.closedByName}`;
  return (
    <p className={styles.detail}>
      {registerName} {people}
      <br />
      ข้อมูลถึง {timeText(readAt, readAt)}
    </p>
  );
}

function DetailCards({ shift, refunds, movements, readAt }: ShiftDetail) {
  return (
    <>
      <ShiftNotice shift={shift} />
      <CashCard shift={shift} />
      <SalesCard
        billCount={shift.billCount}
        totalSatang={shift.totalSatang}
        payments={shift.payments}
      />
      <RefundsCard
        now={readAt}
        refunds={refunds.map(({ id, receiptNo, refundedAt, staffName, ...refund }) => ({
          ...refund,
          opId: id,
          billNo: receiptNo,
          at: refundedAt,
          byName: staffName,
        }))}
      />
      <MovementsCard
        movements={movements.map(({ id, staffName, ...movement }) => ({
          ...movement,
          opId: id,
          byName: staffName,
        }))}
      />
    </>
  );
}

function ShiftNotice({ shift }: { shift: ShiftSummary }) {
  const missing = missingFromServer(shift);
  if (missing !== 0) {
    return (
      <Notice>
        <strong>ยอดไม่ตรงกับบิลที่เซิร์ฟเวอร์มี</strong>
        <p>ต่างกัน {formatBaht(Math.abs(missing))} มักเกิดจากรายการที่รออยู่ในเมนู "บิลที่ต้องตรวจ"</p>
      </Notice>
    );
  }
  if (shift.closing) return null;
  return (
    <Notice>
      <strong>{shift.isDeviceRevoked ? 'เครื่องที่เปิดกะนี้ถูกถอดแล้ว' : 'กะนี้ยังไม่ปิด'}</strong>
      <p>
        {shift.isDeviceRevoked
          ? 'จึงปิดกะนี้จากเครื่องนั้นไม่ได้แล้ว ถ้าเคยปิดไว้ก่อนถูกถอด ให้ดูในเมนู "บิลที่ต้องตรวจ"'
          : 'ถ้าคนขายปิดแล้ว เครื่องนั้นอาจยังไม่ได้ส่งข้อมูล หรือการปิดกะรออยู่ในเมนู "บิลที่ต้องตรวจ"'}
      </p>
    </Notice>
  );
}

function CashCard({ shift }: { shift: ShiftSummary }) {
  const { closing, serverExpectedSatang } = shift;
  const missing = missingFromServer(shift);
  const result = resultText(closing);
  const notes = [shiftReasonText(closing?.reason ?? null), countedText(closing)];
  return (
    <Card>
      <h2>เงินสดในลิ้นชัก</h2>
      <dl className={styles.lines}>
        <DrawerLines amounts={shift} />
        {missing !== 0 && (
          <>
            <Line label="รวมจากบิลที่เซิร์ฟเวอร์มี" value={formatBaht(serverExpectedSatang)} />
            <Line label="ยังไม่อยู่บนเซิร์ฟเวอร์" value={formatBaht(missing)} />
          </>
        )}
        {closing ? (
          <>
            <Line
              label={missing === 0 ? 'ควรมี' : 'ควรมีตอนปิดกะ'}
              value={formatBaht(closing.expectedSatang)}
              tone="total"
            />
            <Line label="นับได้" value={formatBaht(closing.countedSatang)} tone="total" />
            <Line label="ผล" value={result.text} tone={result.tone === 'bad' ? 'bad' : 'total'} />
          </>
        ) : (
          <Line label="ควรมีถึงตอนนี้" value={formatBaht(serverExpectedSatang)} tone="total" />
        )}
      </dl>
      {notes.map(
        (note) =>
          note && (
            <p key={note} className={styles.detail}>
              {note}
            </p>
          ),
      )}
    </Card>
  );
}
