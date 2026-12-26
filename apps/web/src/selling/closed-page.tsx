import { CHANNEL_NAMES, tableLabel } from '@pos/core';
import { Button, Card, formatBaht, ignoreRepeatTap } from '../platform/index.ts';
import { ReceiptDialog } from '../receipt-tax/index.ts';
import type { ClosedBill, DeviceDatabase } from '../sync/index.ts';
import styles from './payment.module.css';

/** `scanned` คือมีการสแกนขณะเปิดใบเสร็จ */
export type ReceiptView = 'closed' | 'open' | 'scanned';

type ClosedPageProps = {
  database: DeviceDatabase;
  closed: ClosedBill;
  receipt: ReceiptView;
  onReceipt: (view: ReceiptView) => void;
  onNext: () => void;
};

/** แสดงหลังบันทึกบิลลงเครื่องสำเร็จแล้วเท่านั้น */
export function ClosedPage({ database, closed, receipt, onReceipt, onNext }: ClosedPageProps) {
  const { opId, documentNo, totalSatang, changeSatang, queueNo, channel, tableName } = closed;
  const nextText = tableName === null ? 'ขายบิลต่อไป' : 'กลับไปหน้าโต๊ะ';
  const channelName = CHANNEL_NAMES[channel];
  const { isPractice } = database;
  const title = isPractice ? 'ปิดบิลทดสอบแล้ว' : 'ปิดบิลแล้ว';
  return (
    <>
      <section className={styles.closed} aria-label={title}>
        <Card>
          <div className={styles.closedBody}>
            <div role="status">
              <h1>{title}</h1>
              <p>
                {!isPractice && documentNo} ยอด {formatBaht(totalSatang)}
              </p>
              <div className={styles.change}>
                <span>เงินทอน</span>
                <strong>{formatBaht(changeSatang)}</strong>
              </div>
              {tableName !== null && (
                <div className={styles.queue}>
                  <strong>{tableLabel(tableName)}</strong>
                </div>
              )}
              {queueNo && (
                <div className={styles.queue}>
                  <span>คิว</span>
                  <strong>{queueNo}</strong>
                  {channelName && <span>{channelName}</span>}
                </div>
              )}
            </div>
            <Button
              variant="next"
              onClick={({ nativeEvent }) => {
                // หน้าขายมาแทนที่ปุ่มนี้ทันที การแตะซ้ำจึงอาจไปโดนสินค้า
                ignoreRepeatTap(nativeEvent);
                onNext();
              }}
            >
              {isPractice ? 'ลองขายอีกบิล' : nextText}
            </Button>
            {/* อยู่ใต้ปุ่มเหลือง ปุ่มที่กดทุกบิลจึงไม่ขยับ */}
            <Button onClick={() => onReceipt('open')}>{isPractice ? 'ดูใบทดสอบ' : 'ดูใบเสร็จ'}</Button>
          </div>
        </Card>
      </section>
      {receipt !== 'closed' && (
        <ReceiptDialog
          database={database}
          opId={opId}
          wasScanned={receipt === 'scanned'}
          onClose={() => onReceipt('closed')}
        />
      )}
    </>
  );
}
