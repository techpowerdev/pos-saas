import { METHOD_NAMES, type PaymentAmount } from '@pos/core';
import { Card, formatBaht } from '../platform/index.ts';
import { type ClosedShift, refundText, timeText } from '../sync/index.ts';
import { Line } from './cash-lines.tsx';
import { MovementList, type ShownMovement } from './cash-movements.tsx';
import styles from './shift.module.css';

type Refund = ClosedShift['report']['refunds'][number];
type RefundsCardProps = {
  refunds: readonly (Pick<
    Refund,
    'opId' | 'documentNo' | 'billNo' | 'at' | 'byName' | 'approverName' | 'method' | 'totalSatang'
  > & { reason: string })[];
  now: string;
};

export function RefundsCard({ refunds, now }: RefundsCardProps) {
  if (refunds.length === 0) return null;
  const refundedSatang = refunds.reduce((total, { totalSatang }) => total + totalSatang, 0);
  return (
    <Card>
      <h2>
        คืนเงิน {refunds.length.toLocaleString('en')} ใบ {formatBaht(-refundedSatang)}
      </h2>
      <ul className={styles.movements}>
        {refunds.map((refund) => (
          <li key={refund.opId} className={styles.movement}>
            <div>
              <strong>
                {refund.documentNo} จาก {refund.billNo}
              </strong>
              <small>
                {timeText(refund.at, now)}
                {refund.byName && ` โดย ${refund.byName}`}
                {refund.approverName && ` อนุมัติโดย ${refund.approverName}`}
              </small>
              <small>{refundText(refund)}</small>
            </div>
            <strong>{formatBaht(-refund.totalSatang)}</strong>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function MovementsCard({ movements }: { movements: readonly ShownMovement[] }) {
  if (movements.length === 0) return null;
  return (
    <Card>
      <h2>เงินเข้า-ออก {movements.length.toLocaleString('en')} รายการ</h2>
      <MovementList movements={movements} />
    </Card>
  );
}

type SalesCardProps = {
  billCount: number;
  totalSatang: number;
  payments: readonly Pick<PaymentAmount, 'method' | 'amountSatang'>[];
};

export function SalesCard({ billCount, totalSatang, payments }: SalesCardProps) {
  return (
    <Card>
      <h2>
        ขาย {billCount.toLocaleString('en')} บิล {formatBaht(totalSatang)}
      </h2>
      <dl className={styles.lines}>
        {payments.map(({ method, amountSatang }) => (
          <Line
            key={method}
            label={`${METHOD_NAMES[method]}${method === 'cash' ? '' : ' (คนขายยืนยันเอง)'}`}
            value={formatBaht(amountSatang)}
          />
        ))}
      </dl>
    </Card>
  );
}
