import { useEffect, useState } from 'react';
import { Button, Dialog, formatBaht, Notice } from '../platform/index.ts';
import type { Attention } from './attention.ts';
import type { SyncStatus } from './contact.ts';
import type { DeviceDatabase } from './database.ts';
import { type PendingBill, readPendingBills } from './pending-bills.ts';
import { sendNow, sendPreviousNow } from './sync-loop.ts';
import styles from './sync-panel.module.css';

const BILL_LIMIT = 20;
const MINUTE_MS = 60_000;

const timeFormat = new Intl.DateTimeFormat('th-TH', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Bangkok',
});
const count = (value: number) => value.toLocaleString('en');

const DAY_MINUTES = 24 * 60;
/** นาฬิกาที่ตั้งผิดเป็นปีอ่านเป็นนาทีไม่รู้เรื่อง */
function durationText(ms: number): string {
  const minutes = Math.round(ms / MINUTE_MS);
  if (minutes >= DAY_MINUTES) return `${count(Math.round(minutes / DAY_MINUTES))} วัน`;
  return minutes >= 120 ? `${count(Math.round(minutes / 60))} ชั่วโมง` : `${count(minutes)} นาที`;
}

/** บอกว่าเกิดอะไร และต้องทำอะไรต่อ */
function attentionText(
  name: Attention,
  { clockSkewMs, stuck, quarantined, previous }: SyncStatus,
): string {
  const skew = clockSkewMs ?? 0;
  switch (name) {
    case 'pending_too_long':
      return 'มีรายการค้างเกิน 24 ชั่วโมง ต่ออินเทอร์เน็ตแล้วกดลองส่งอีกครั้ง';
    case 'wrong_clock':
      return `นาฬิกาเครื่องนี้${skew > 0 ? 'เร็ว' : 'ช้า'}ไป ${durationText(Math.abs(skew))} แอปใช้เวลาจริงในบิลให้แล้ว ขายต่อได้เลย ว่างแล้วเปิดการตั้งเวลาอัตโนมัติในการตั้งค่าของเครื่อง`;
    case 'stuck':
      return `ระบบยังไม่รับ ${count(stuck + previous.stuck)} รายการ แอปลองส่งให้เองเรื่อย ๆ ถ้ายังไม่หายให้ติดต่อผู้ดูแลระบบ`;
    case 'previous_refused':
      return `ระบบไม่รับ ${count(previous.refused)} รายการจากการจับคู่ครั้งก่อน ยังอยู่ในเครื่องนี้ อย่าลบแอปหรือล้างข้อมูลเบราว์เซอร์ และติดต่อผู้ดูแลระบบ`;
    case 'storage_low':
      return 'พื้นที่ในเครื่องเหลือน้อย ลบไฟล์หรือแอปอื่นที่ไม่ใช้ ถ้าเต็มจะปิดบิลไม่ได้';
    case 'quarantined':
      return `มี ${count(quarantined)} รายการที่ระบบตรวจไม่ผ่าน ถึงระบบแล้ว ไม่ต้องขายซ้ำ ให้เจ้าของเปิดดูที่เมนูบิลที่ต้องตรวจ`;
  }
}

type SyncPanelProps = {
  database: DeviceDatabase;
  status: SyncStatus;
  attention: Attention[];
  isPersisted: boolean;
  onClose: () => void;
};

export function SyncPanel(props: SyncPanelProps) {
  const { database, status, attention, isPersisted, onClose } = props;
  const [latestBills, setLatestBills] = useState<PendingBill[]>([]);
  // รายการอ่านตามหลังสถานะ ส่งครบแล้วจึงต้องไม่เหลือบิลค้างบนจอ
  const bills = status.pending > 0 ? latestBills : [];
  const { previous } = status;
  const waiting = status.pending + previous.waiting;
  const canRetry = waiting + previous.refused > 0;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: สถานะเปลี่ยนทุกครั้งที่คิวเปลี่ยน
  useEffect(() => {
    let isCurrent = true;
    readPendingBills(database, BILL_LIMIT + 1).then(
      (latest) => isCurrent && setLatestBills(latest),
      () => {},
    );
    return () => {
      isCurrent = false;
    };
  }, [database, status]);
  const retry = async () => {
    setBusy(true);
    const sent = await Promise.all([
      sendNow(),
      previous.waiting + previous.refused === 0 || sendPreviousNow(),
    ]);
    setFailed(!sent.every(Boolean));
    setBusy(false);
  };

  return (
    <Dialog title="การส่งข้อมูล" onClose={onClose}>
      <div role="status">
        <strong>{waiting > 0 ? `รอส่ง ${count(waiting)} รายการ` : 'ส่งครบแล้ว'}</strong>
        <p className={styles.detail}>ติดต่อระบบล่าสุด {timeFormat.format(status.contactAt)}</p>
      </div>
      {status.resending > 0 && (
        <Notice icon="cloud">
          กำลังส่งบิลเดิมขึ้นระบบอีกครั้ง ไม่ต้องขายซ้ำ เหลือ {count(status.resending)} รายการ
        </Notice>
      )}
      {attention.map((name) => (
        <Notice key={name} tone="error">
          {attentionText(name, status)}
        </Notice>
      ))}
      {(previous.waiting > 0 || previous.otherShop > 0) && (
        <section aria-label="จากการจับคู่ครั้งก่อน">
          <strong>จากการจับคู่ครั้งก่อน</strong>
          {previous.waiting > 0 && (
            <p className={styles.detail}>
              รอส่ง {count(previous.waiting)} รายการ แอปส่งให้เอง
              แล้วเจ้าของกดรับที่เมนูบิลที่ต้องตรวจจึงจะนับในยอดขาย
            </p>
          )}
          {previous.otherShop > 0 && (
            <p className={styles.detail}>
              ของร้านอื่น {count(previous.otherShop)} รายการ ส่งจากร้านนี้ไม่ได้ ยังเก็บไว้ในเครื่อง
            </p>
          )}
        </section>
      )}
      {waiting > 0 && (
        <Notice icon="cloud">
          รายการที่รอส่งอยู่ในเครื่องนี้ที่เดียว ขายต่อได้ แต่อย่าลบแอปหรือล้างข้อมูลเบราว์เซอร์
        </Notice>
      )}
      {!isPersisted && (
        <Notice icon="cloud">เบราว์เซอร์อาจล้างข้อมูลเองเมื่อเครื่องใกล้เต็ม ต่อเน็ตส่งบิลบ่อย ๆ</Notice>
      )}
      {failed && !busy && canRetry && (
        <Notice tone="error">ยังส่งไม่สำเร็จ รายการยังอยู่ครบ ตรวจอินเทอร์เน็ตแล้วลองใหม่</Notice>
      )}
      {canRetry && (
        <Button variant="next" disabled={busy} onClick={retry}>
          {busy ? 'กำลังส่ง' : 'ลองส่งอีกครั้ง'}
        </Button>
      )}
      {bills.length > 0 && (
        <ul className={styles.bills} aria-label="บิลที่รอส่ง">
          {bills.slice(0, BILL_LIMIT).map(({ opId, number, soldAt, totalSatang }) => (
            <li key={opId}>
              <span>
                <strong>{number ?? 'บิลที่อ่านเลขไม่ได้'}</strong>
                <span className={styles.detail}>{timeFormat.format(new Date(soldAt))}</span>
              </span>
              {totalSatang !== null && <span>{formatBaht(totalSatang)}</span>}
            </li>
          ))}
        </ul>
      )}
      {bills.length > BILL_LIMIT && (
        <p className={styles.detail}>
          แสดง {BILL_LIMIT} บิลแรก จากทั้งหมด {count(status.pending)} รายการ
        </p>
      )}
    </Dialog>
  );
}
