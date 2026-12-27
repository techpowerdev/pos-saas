import type { ServerBill } from '@pos/core';
import { useEffect, useState } from 'react';
import { Button, formatBaht, Notice, TextField } from '../platform/index.ts';
import {
  type DeviceDatabase,
  fullReceiptNo,
  type LocalBill,
  saleTimeIso,
  timeText,
  useBill,
  useBillLookup,
  useBills,
} from '../sync/index.ts';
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

type BillRowProps = { bill: LocalBill; isOpen: boolean; isLocked: boolean; onOpen: () => void };

function BillRow({ bill, isOpen, isLocked, onOpen }: BillRowProps) {
  const status = statusOf(bill);
  return (
    <li>
      <button
        type="button"
        aria-current={isOpen ? 'true' : undefined}
        disabled={isLocked}
        onClick={onOpen}
      >
        <span className={styles.rowHeading}>
          <strong>{bill.documentNo}</strong>
          <strong>{formatBaht(bill.totalSatang)}</strong>
        </span>
        <span className={styles.rowHeading}>
          <small>
            {timeText(bill.soldAt, saleTimeIso())} {paidBy(bill)}
          </small>
          <small data-tone={status.tone}>{status.text}</small>
        </span>
      </button>
    </li>
  );
}

type ServerResultProps = BillListProps & { documentNo: string };

/** ไม่พบในเครื่อง จึงถามเซิร์ฟเวอร์ด้วยเลขเต็ม */
function ServerResult({ documentNo, ...props }: ServerResultProps) {
  const { lookup, retry } = useBillLookup(documentNo);
  switch (lookup.name) {
    case 'loading':
      return <p role="status">กำลังค้นบิลของเครื่องอื่น</p>;
    case 'missing':
      return (
        <p role="status">
          ไม่พบบิล {documentNo} ในร้านนี้ ถ้าเพิ่งขายจากเครื่องอื่น บิลอาจยังไม่ส่ง ให้เครื่องนั้นต่อเน็ตก่อน
        </p>
      );
    case 'failed':
      return (
        <>
          <Notice tone="error">
            ไม่พบบิล {documentNo} ในเครื่องนี้ และค้นบิลของเครื่องอื่นไม่ได้ ต้องต่อเน็ตก่อน
          </Notice>
          <Button onClick={retry}>ลองใหม่</Button>
        </>
      );
    default:
      return <ServerBillRow {...props} server={lookup.bill} />;
  }
}

/** รวมใบคืนของเครื่องนี้ที่ยังไม่ส่งด้วย */
function ServerBillRow({
  server,
  database,
  openId,
  isLocked,
  onOpen,
}: Omit<ServerResultProps, 'documentNo'> & { server: ServerBill }) {
  const { orderId } = server;
  const { result, retry } = useBill(database, orderId, server);
  if (result === 'loading') return null;
  if (result === 'failed' || !result.value) {
    return (
      <>
        <Notice tone="error">อ่านใบคืนเงินในเครื่องไม่สำเร็จ ลองใหม่อีกครั้ง</Notice>
        <Button onClick={retry}>ลองใหม่</Button>
      </>
    );
  }
  return (
    <ul className={styles.bills}>
      <BillRow
        bill={result.value}
        isOpen={orderId === openId}
        isLocked={isLocked}
        onOpen={() => onOpen(orderId, server)}
      />
    </ul>
  );
}

type BillListProps = {
  database: DeviceDatabase;
  /** บิลที่เปิดอยู่ */
  openId: string | null;
  isLocked: boolean;
  /** `server` มีค่าเมื่อได้บิลมาจากเซิร์ฟเวอร์ */
  onOpen: (orderId: string, server: ServerBill | null) => void;
};

/** บิลที่ขายจากเครื่องนี้ ใหม่สุดก่อน ค้นด้วยเลขเต็มที่ไม่มีในเครื่องจึงถามเซิร์ฟเวอร์ */
export function BillList(props: BillListProps) {
  const { database, openId, isLocked, onOpen } = props;
  const [typed, setTyped] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const search = useSettled(typed.trim());
  const { result, retry } = useBills(database, limit, search);

  const notFound = (searched: string) => {
    if (searched === '') return <p role="status">ยังไม่มีบิลที่ขายจากเครื่องนี้</p>;
    const documentNo = fullReceiptNo(searched);
    if (documentNo) return <ServerResult key={documentNo} {...props} documentNo={documentNo} />;
    return (
      <p role="status">
        ไม่พบบิล {searched} ในเครื่องนี้ ถ้าขายจากเครื่องอื่นหรือนานแล้ว ใส่เลขเต็มบนใบเสร็จ เช่น R02A-000593
      </p>
    );
  };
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
        {bills.length === 0 && unreadable === 0 && notFound(searched)}
        {bills.length > 0 && (
          <ul className={styles.bills}>
            {bills.map((bill) => (
              <BillRow
                key={bill.orderId}
                bill={bill}
                isOpen={bill.orderId === openId}
                isLocked={isLocked}
                onOpen={() => onOpen(bill.orderId, null)}
              />
            ))}
          </ul>
        )}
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
        hint="บิลของเครื่องนี้ใส่แค่ 593 ได้ บิลของเครื่องอื่นหรือเก่ากว่า 30 วันใส่เลขเต็ม เช่น R02A-000593"
        onChange={(event) => {
          setTyped(event.target.value);
          setLimit(PAGE_SIZE);
        }}
      />
      {content()}
    </div>
  );
}
