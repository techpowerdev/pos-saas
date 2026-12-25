import { METHOD_NAMES, type PaymentAmount } from '@pos/core';
import { Button, Card, formatBaht, formatQuantity } from '../platform/index.ts';
import { type ClosedShift, type OwnerApproval, refundText, timeText } from '../sync/index.ts';
import { CashLines, differenceOf, Line, REASON_LABELS } from './cash-lines.tsx';
import { MovementList } from './cash-movements.tsx';
import styles from './shift.module.css';

const OTHER_METHODS = [
  'promptpay',
  'transfer',
  'card',
] as const satisfies PaymentAmount['method'][];

function approvalText(approval: OwnerApproval): { what: string; value: string } {
  if (approval.type === 'discount') {
    const { documentNo, discountSatang } = approval;
    return { what: `ส่วนลดบิล ${documentNo ?? ''}`.trim(), value: formatBaht(discountSatang) };
  }
  if (approval.type === 'refund') {
    const { documentNo, totalSatang } = approval;
    return { what: `คืนเงิน ${documentNo ?? ''}`.trim(), value: formatBaht(-totalSatang) };
  }
  const { product, qtyMilli } = approval;
  return {
    what: `นับสต๊อกใหม่ ${product?.name ?? 'สินค้าที่เลิกขายแล้ว'}`,
    value: `${formatQuantity(qtyMilli)} ${product?.unitName ?? ''}`.trim(),
  };
}

type ClosedShiftPageProps = { closed: ClosedShift; onOpenNew: () => void };

/** สรุปของกะที่บันทึกแล้ว ใช้ข้อมูลในเครื่องเท่านั้น */
export function ClosedShiftPage({ closed, onOpenNew }: ClosedShiftPageProps) {
  const { opened, closing, report } = closed;
  const { sales, approvals, movements, refunds } = report;
  const now = new Date().toISOString();
  const difference = differenceOf(closing);
  const refundedSatang = refunds.reduce((total, { totalSatang }) => total + totalSatang, 0);
  const by = (name: string | null) => (name ? ` โดย ${name}` : '');
  return (
    <div className={styles.page}>
      <div role="status">
        <h1>ปิดกะแล้ว</h1>
        <p className={styles.detail}>
          เปิด {timeText(opened.openedAt, now)}
          {by(opened.byName)}
          <br />
          ปิด {timeText(closing.closedAt, now)}
          {by(closing.byName)}
        </p>
      </div>
      <Card>
        <h2>เงินสดในลิ้นชัก</h2>
        <CashLines
          report={report}
          countedSatang={closing.countedSatang}
          expectedSatang={closing.expectedSatang}
        />
        <dl className={styles.lines}>
          <Line
            label={`${difference.label}${closing.reason ? ` (${REASON_LABELS[closing.reason]})` : ''}`}
            value={difference.value}
            tone={difference.satang < 0 ? 'bad' : 'total'}
          />
        </dl>
      </Card>
      {refunds.length > 0 && (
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
                    {by(refund.byName)}
                    {refund.approverName && ` อนุมัติโดย ${refund.approverName}`}
                  </small>
                  <small>{refundText(refund)}</small>
                </div>
                <strong>{formatBaht(-refund.totalSatang)}</strong>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {movements.length > 0 && (
        <Card>
          <h2>เงินเข้า-ออก {movements.length.toLocaleString('en')} รายการ</h2>
          <MovementList movements={movements} />
        </Card>
      )}
      <Card>
        <h2>
          ขาย {sales.billCount.toLocaleString('en')} บิล {formatBaht(sales.totalSatang)}
        </h2>
        <dl className={styles.lines}>
          <Line label={METHOD_NAMES.cash} value={formatBaht(sales.receivedSatang.cash)} />
          {OTHER_METHODS.filter((method) => sales.receivedSatang[method] > 0).map((method) => (
            <Line
              key={method}
              label={`${METHOD_NAMES[method]} (คนขายยืนยันเอง)`}
              value={formatBaht(sales.receivedSatang[method])}
            />
          ))}
        </dl>
      </Card>
      <Card>
        <h2>
          {approvals.length === 0
            ? 'ไม่มีการใช้ PIN เจ้าของ'
            : `ใช้ PIN เจ้าของ ${approvals.length.toLocaleString('en')} ครั้ง`}
        </h2>
        {approvals.length > 0 && (
          <dl className={styles.lines}>
            {approvals.map((approval) => {
              const { what, value } = approvalText(approval);
              return (
                <Line
                  key={approval.opId}
                  label={`${timeText(approval.at, now)} ${what} อนุมัติโดย ${approval.approverName ?? 'เจ้าของ'}`}
                  value={value}
                />
              );
            })}
          </dl>
        )}
      </Card>
      <Button variant="next" onClick={onOpenNew}>
        เปิดกะใหม่
      </Button>
    </div>
  );
}
