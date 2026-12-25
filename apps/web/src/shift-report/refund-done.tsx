import type { RefundMethod } from '@pos/core';
import { useState } from 'react';
import { Button, formatBaht } from '../platform/index.ts';
import { ReceiptDialog } from '../receipt-tax/index.ts';
import type { DeviceDatabase, LocalRefund } from '../sync/index.ts';
import styles from './bills.module.css';

const NEXT_STEPS: Record<RefundMethod, string> = {
  cash: 'จ่ายเงินสดคืนลูกค้า',
  transfer: 'โอนคืนลูกค้าในแอปธนาคาร',
  card: 'ทำรายการคืนที่เครื่องรูดบัตร',
};

type RefundDoneProps = { database: DeviceDatabase; refund: LocalRefund; onDone: () => void };

/** แสดงหลังบันทึกใบคืนลงเครื่องสำเร็จแล้วเท่านั้น */
export function RefundDone({ database, refund, onDone }: RefundDoneProps) {
  const [isSlipOpen, setIsSlipOpen] = useState(false);
  const { opId, method, totalSatang, documentNo, billNo, approverName } = refund;
  return (
    <div className={styles.side}>
      <div role="status">
        <h1>บันทึกการคืนเงินแล้ว</h1>
        <div className={styles.payout}>
          <span>{totalSatang > 0 ? NEXT_STEPS[method] : 'ไม่มีเงินที่ต้องคืน'}</span>
          <strong>{formatBaht(totalSatang)}</strong>
        </div>
        <p className={styles.detail}>
          ใบคืนเงิน {documentNo}
          <br />
          อ้างบิล {billNo}
          {approverName && ` อนุมัติโดย ${approverName}`}
        </p>
      </div>
      <Button variant="next" onClick={onDone}>
        เสร็จแล้ว
      </Button>
      <Button onClick={() => setIsSlipOpen(true)}>ดูใบคืนเงิน</Button>
      {isSlipOpen && (
        <ReceiptDialog
          kind="refund"
          database={database}
          opId={opId}
          onClose={() => setIsSlipOpen(false)}
        />
      )}
    </div>
  );
}
