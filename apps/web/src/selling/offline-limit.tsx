import { type ReactNode, useEffect, useState } from 'react';
import { Button, Card, Notice } from '../platform/index.ts';
import { OFFLINE_LIMIT_DAYS, type SyncStatus, syncNow } from '../sync/index.ts';
import styles from './sale.module.css';

const FAILED = 'ยังต่อเซิร์ฟเวอร์ไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่';

/** สำเร็จแล้วสถานะในเครื่องเปลี่ยนเอง ปุ่มและคำเตือนจึงหายไปทั้งชุด */
function useRetry() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // เครื่องที่เพิ่งตื่นหรือถูกเลื่อนนาฬิกาอาจมีเน็ตอยู่แล้ว จึงลองเองหนึ่งครั้งโดยไม่รอรอบถัดไป
  useEffect(() => {
    void syncNow();
  }, []);
  const retry = async () => {
    setBusy(true);
    setFailed(!(await syncNow()));
    setBusy(false);
  };
  return { busy, failed, retry };
}

const waitingText = (pending: number) =>
  pending > 0 ? ` มี ${pending.toLocaleString('en')} รายการรอส่ง` : '';

type OfflineProps = { status: SyncStatus };

/** เหนือหน้าขาย ตั้งแต่ใกล้ครบกำหนดจนกว่าจะต่อเน็ต */
export function OfflineNotice({ status: { offline, pending } }: OfflineProps) {
  const { busy, failed, retry } = useRetry();
  const limit =
    offline.level === 'blocked'
      ? 'ปิดบิลนี้ได้ แต่เปิดบิลใหม่ไม่ได้จนกว่าจะต่อเน็ต'
      : `เหลืออีก ${offline.hoursLeft} ชั่วโมง ถ้าครบ ${OFFLINE_LIMIT_DAYS} วันจะเปิดบิลใหม่ไม่ได้`;
  return (
    <section className={styles.offline} aria-label="ไม่ได้ต่อเน็ตนาน">
      <Notice tone="error" icon="cloud">
        <strong>ไม่ได้ต่อเน็ตมา {offline.days} วัน</strong> {limit}
        {waitingText(pending)}
        {failed && !busy && <p>{FAILED}</p>}
      </Notice>
      <Button variant="next" size="small" disabled={busy} onClick={retry}>
        {busy ? 'กำลังส่ง' : 'ลองส่งอีกครั้ง'}
      </Button>
    </section>
  );
}

type OfflineLockProps = OfflineProps & {
  /** บิลที่พักไว้ก่อนครบกำหนดยังเรียกมาปิดได้ */
  children?: ReactNode;
};

/** แทนหน้าขายเมื่อครบกำหนดและไม่มีบิลที่ทำค้าง */
export function OfflineLock({ status: { offline, pending }, children }: OfflineLockProps) {
  const { busy, failed, retry } = useRetry();
  return (
    <div className={styles.message}>
      <Card>
        <div className={styles.lock}>
          <h1>ต่อเน็ตก่อนเปิดบิลใหม่</h1>
          <p>เครื่องนี้ไม่ได้ติดต่อระบบมา {offline.days} วัน ต่อเน็ตสักครู่ แล้วขายต่อได้ทันที</p>
          <div>
            <p>ถ้าเน็ตร้านใช้ไม่ได้ ใช้เน็ตจากมือถือแทน</p>
            <ol className={styles.steps}>
              <li>เปิดฮอตสปอตในมือถือที่มีเน็ต</li>
              <li>เปิด Wi-Fi ของเครื่องนี้ แล้วเลือกชื่อมือถือเครื่องนั้น</li>
              <li>กลับมาหน้านี้ แล้วกด “ลองเชื่อมต่ออีกครั้ง”</li>
            </ol>
            <p>ถ้าเครื่องนี้ใส่ซิมอยู่ เปิดเน็ตมือถือในเครื่องได้เลย</p>
          </div>
          {pending > 0 && (
            <Notice icon="cloud">
              มี {pending.toLocaleString('en')} รายการรอส่ง อยู่ในเครื่องนี้ที่เดียว
              อย่าลบแอปหรือล้างข้อมูลเบราว์เซอร์
            </Notice>
          )}
          {failed && !busy && <Notice tone="error">{FAILED}</Notice>}
          <Button variant="next" disabled={busy} onClick={retry}>
            {busy ? 'กำลังเชื่อมต่อ' : 'ลองเชื่อมต่ออีกครั้ง'}
          </Button>
          {children}
        </div>
      </Card>
    </div>
  );
}
