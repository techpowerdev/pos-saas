import { SHIFT_DIFFERENCE_REASONS, type ShiftDifferenceReason } from '@pos/core';
import { useState } from 'react';
import { Button, Card, ChoiceGroup, Notice } from '../platform/index.ts';
import type { ShiftReport } from '../sync/index.ts';
import { CashLines, differenceOf } from './cash-lines.tsx';
import { REASON_LABELS } from './reason-names.ts';
import styles from './shift.module.css';

type ResultPageProps = {
  report: ShiftReport;
  countedSatang: number;
  isBusy: boolean;
  error: string | null;
  onRecount: () => void;
  onClose: (reason: ShiftDifferenceReason | null) => void;
};

export function ResultPage(props: ResultPageProps) {
  const { report, countedSatang, isBusy, error, onRecount, onClose } = props;
  const [reason, setReason] = useState<ShiftDifferenceReason | null>(null);
  const { expectedSatang } = report;
  const difference = differenceOf({ countedSatang, expectedSatang });
  return (
    <div className={styles.columns}>
      <Card>
        <h1>ผลการนับ</h1>
        <CashLines report={report} countedSatang={countedSatang} expectedSatang={expectedSatang} />
        <p className={styles.detail}>โอนและบัตรไม่อยู่ในลิ้นชัก ดูยอดได้ในสรุปหลังปิดกะ</p>
      </Card>
      <Card>
        <div className={styles.side}>
          <div className={styles.difference} role="status" data-short={difference.satang < 0}>
            <span>{difference.label}</span>
            <strong>{difference.value}</strong>
          </div>
          {difference.satang !== 0 && (
            <ChoiceGroup
              label="สาเหตุ (ไม่บังคับ)"
              options={SHIFT_DIFFERENCE_REASONS.map((value) => ({
                value,
                label: REASON_LABELS[value],
              }))}
              value={reason}
              onChange={(value) => setReason(value === reason ? null : value)}
            />
          )}
          {reason === 'unrecorded_payout' && difference.satang !== 0 && (
            <Notice>กดนับใหม่แล้วบันทึกเงินออกก่อนปิดกะ ยอดจะตรงกับเงินจริง</Notice>
          )}
          <Notice>นับใหม่ได้ เจ้าของจะเห็นผลครั้งแรกในประวัติด้วย</Notice>
          {error && <Notice tone="error">{error}</Notice>}
          <Button disabled={isBusy} onClick={onRecount}>
            นับใหม่
          </Button>
          <Button variant="next" disabled={isBusy} onClick={() => onClose(reason)}>
            {isBusy ? 'กำลังบันทึก' : 'ปิดกะ'}
          </Button>
        </div>
      </Card>
    </div>
  );
}
