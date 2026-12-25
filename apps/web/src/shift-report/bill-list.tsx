import { useEffect, useState } from 'react';
import { Button, formatBaht, Notice, TextField } from '../platform/index.ts';
import { type DeviceDatabase, type LocalBill, timeText, useBills } from '../sync/index.ts';
import { paidBy } from './bill-page.tsx';
import styles from './bills.module.css';

const PAGE_SIZE = 50;
/** รอให้พิมพ์เลขจบก่อนค้น */
const TYPING_MS = 300;

function statusOf({ refundState, isPending }: LocalBill) {
  const refund = { none: null, partial: 'คืนบางส่วน', full: 'คืนแล้ว' }[refundState];
  if (refund) return { tone: 'bad', text: isPending ? `${refund} รอส่ง` : refund };
  return isPending ? { tone: 'info', text: 'รอส่ง' } : { tone: undefined, text: 'ส่งแล้ว' };
}

function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), TYPING_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

type BillListProps = {
  database: DeviceDatabase;
  /** บิลที่เปิดอยู่ */
  openId: string | null;
  isLocked: boolean;
  onOpen: (orderId: string) => void;
};

/** บิลที่ขายจากเครื่องนี้ ใหม่สุดก่อน อ่านจากในเครื่องเท่านั้น */
export function BillList({ database, openId, isLocked, onOpen }: BillListProps) {
  const [typed, setTyped] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const search = useSettled(typed.trim());
  const { result, retry } = useBills(database, limit, search);
  const now = new Date().toISOString();

  const content = () => {
    if (result === 'loading') return <p role="status">กำลังอ่านบิล</p>;
    if (result === 'failed') {
      return (
        <>
          <Notice tone="error">อ่านบิลในเครื่องไม่สำเร็จ บิลยังอยู่ ลองใหม่อีกครั้ง</Notice>
          <Button onClick={retry}>ลองใหม่</Button>
        </>
      );
    }
    const { bills, hasMore, unreadable, search: searched } = result.value;
    if (searched !== typed.trim()) return <p role="status">กำลังค้น</p>;
    return (
      <>
        {unreadable > 0 && (
          <Notice tone="error">
            มี {unreadable.toLocaleString('en')} บิลที่แอปรุ่นนี้อ่านไม่ได้ บิลยังอยู่ในเครื่อง อัปเดตแอปเพื่อดู
          </Notice>
        )}
        {bills.length === 0 && unreadable === 0 && (
          <p role="status">{searched ? `ไม่พบบิล ${searched} ในเครื่องนี้` : 'ยังไม่มีบิลที่ขายจากเครื่องนี้'}</p>
        )}
        <ul className={styles.bills}>
          {bills.map((bill) => {
            const status = statusOf(bill);
            return (
              <li key={bill.orderId}>
                <button
                  type="button"
                  aria-current={bill.orderId === openId ? 'true' : undefined}
                  disabled={isLocked}
                  onClick={() => onOpen(bill.orderId)}
                >
                  <span className={styles.rowHeading}>
                    <strong>{bill.documentNo}</strong>
                    <strong>{formatBaht(bill.totalSatang)}</strong>
                  </span>
                  <span className={styles.rowHeading}>
                    <small>
                      {timeText(bill.soldAt, now)} {paidBy(bill)}
                    </small>
                    <small data-tone={status.tone}>{status.text}</small>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {hasMore && <Button onClick={() => setLimit(limit + PAGE_SIZE)}>ดูบิลเก่ากว่านี้</Button>}
      </>
    );
  };
  return (
    <div className={styles.side}>
      <h1>บิล</h1>
      <TextField
        label="ค้นเลขบิล"
        icon="search"
        autoComplete="off"
        value={typed}
        hint="ใส่เลขบนใบเสร็จ เช่น 593 ค้นได้เฉพาะบิลที่ขายจากเครื่องนี้ ย้อนหลังราว 30 วัน"
        onChange={(event) => {
          setTyped(event.target.value);
          setLimit(PAGE_SIZE);
        }}
      />
      {content()}
    </div>
  );
}
