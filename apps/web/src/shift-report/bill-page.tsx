import { discountTotals, METHOD_NAMES, quantityText, tableLabel } from '@pos/core';
import { type ReactNode, useState } from 'react';
import { Button, Card, formatBaht, IconButton, Notice } from '../platform/index.ts';
import { ReceiptDialog } from '../receipt-tax/index.ts';
import {
  type BillDetail,
  type DeviceDatabase,
  refundText,
  saleTimeIso,
  timeText,
} from '../sync/index.ts';
import styles from './bills.module.css';
import { Line } from './cash-lines.tsx';

export const paidBy = ({ payments }: Pick<BillDetail, 'payments'>): string =>
  [...new Set(payments.map(({ method }) => METHOD_NAMES[method]))].join(', ');

type OpenDocument = { kind: 'receipt' | 'refund'; opId: string };

type BillPageProps = {
  database: DeviceDatabase;
  bill: BillDetail;
  hasShift: boolean;
  onBack: () => void;
  onRefund: () => void;
  /** ไปหน้าขายเพื่อเปิดกะ */
  onSell: () => void;
};

type OpenDocumentButtonProps = {
  kind: OpenDocument['kind'];
  opId: string | null;
  size?: 'small';
  onOpen: (document: OpenDocument) => void;
  children: ReactNode;
};

/** เอกสารเปิดได้เฉพาะที่อยู่ในเครื่องนี้ */
function OpenDocumentButton({ kind, opId, onOpen, ...props }: OpenDocumentButtonProps) {
  return opId && <Button {...props} onClick={() => onOpen({ kind, opId })} />;
}

export function BillPage(props: BillPageProps) {
  const { database, bill, hasShift, onBack, onRefund, onSell } = props;
  const [opened, setOpened] = useState<OpenDocument | null>(null);
  const { order, opId, documentNo, sellerName, refunds, refundState, otherRegister } = bill;
  const now = saleTimeIso();
  const methods = paidBy(bill);
  const { discountSatang } = discountTotals(order);

  const refundAction = (): ReactNode => {
    if (refundState === 'full') return <Notice icon="ok">คืนเงินบิลนี้ครบแล้ว</Notice>;
    if (bill.isTaxInvoice) {
      return <Notice>บิลที่ออกเป็นใบกำกับภาษียังคืนเงินในระบบไม่ได้</Notice>;
    }
    if (!hasShift) {
      return (
        <>
          <Notice>เปิดกะก่อนจึงคืนเงินได้ เพราะเงินที่คืนต้องหักจากลิ้นชักของกะ</Notice>
          <Button onClick={onSell}>ไปหน้าขายเพื่อเปิดกะ</Button>
        </>
      );
    }
    return (
      <Button variant="danger" onClick={onRefund}>
        คืนเงิน
      </Button>
    );
  };
  return (
    <div className={styles.side}>
      <div className={styles.heading}>
        <IconButton icon="back" label="กลับ" onClick={onBack} />
        <h1>{documentNo}</h1>
      </div>
      <Card>
        <p className={styles.detail}>
          {timeText(order.soldAt, now)}
          {sellerName && ` ขายโดย ${sellerName}`}
          {order.queueNo && ` คิว ${order.queueNo}`}
          {order.table && ` ${tableLabel(order.table.name)}`}
          {otherRegister && ` ที่${otherRegister.name}`}
        </p>
        <dl className={styles.amounts}>
          {order.lines.map((line, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: รายการในบิลที่ปิดแล้วไม่สลับที่
            <div key={index}>
              <dt>
                {quantityText(line)} {line.name}
                {line.modifiers.length > 0 && (
                  <small>{line.modifiers.map(({ name }) => name).join(', ')}</small>
                )}
              </dt>
              <dd>{formatBaht(line.grossSatang)}</dd>
            </div>
          ))}
          {discountSatang > 0 && <Line label="ส่วนลด" value={formatBaht(-discountSatang)} />}
          {order.serviceChargeSatang > 0 && (
            <Line label="ค่าบริการ" value={formatBaht(order.serviceChargeSatang)} />
          )}
          <Line
            label={methods ? `รวม (${methods})` : 'รวม'}
            value={formatBaht(order.totalSatang)}
            tone="total"
          />
        </dl>
      </Card>
      {refunds.length > 0 && (
        <Card>
          <h2>คืนเงินแล้ว {refunds.length.toLocaleString('en')} ใบ</h2>
          <ul className={styles.refunds}>
            {refunds.map((refund) => (
              <li key={refund.refundId}>
                <div className={styles.rowHeading}>
                  <strong>{refund.documentNo}</strong>
                  <strong>{formatBaht(-refund.totalSatang)}</strong>
                </div>
                <small>
                  {timeText(refund.at, now)}
                  {refund.byName && ` โดย ${refund.byName}`}
                  {refund.approverName && ` อนุมัติโดย ${refund.approverName}`}
                </small>
                <small>
                  {refundText(refund)}
                  {refund.isPending && ' (รอส่ง)'}
                </small>
                <OpenDocumentButton
                  size="small"
                  kind="refund"
                  opId={refund.opId}
                  onOpen={setOpened}
                >
                  ดูใบคืนเงิน {refund.documentNo}
                </OpenDocumentButton>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <OpenDocumentButton kind="receipt" opId={opId} onOpen={setOpened}>
        ดูใบเสร็จ
      </OpenDocumentButton>
      {refundAction()}
      <p className={styles.detail}>บิลที่ปิดแล้วแก้หรือลบไม่ได้ ถ้าผิดให้คืนเงินแล้วขายใหม่</p>
      {opened && <ReceiptDialog {...opened} database={database} onClose={() => setOpened(null)} />}
    </div>
  );
}
