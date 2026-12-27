import { useRef, useState } from 'react';
import {
  Button,
  Card,
  formatBaht,
  ignoreRepeatTap,
  Keypad,
  type KeypadKey,
  Notice,
} from '../platform/index.ts';
import {
  type DeviceDatabase,
  LocalError,
  type OpenShift,
  openShift,
  recordTime,
  useMembership,
  useSaleTime,
  useSyncStatus,
} from '../sync/index.ts';
import type { Seller } from './discount.ts';
import { MembershipLock } from './membership-limit.tsx';
import { OfflineLock } from './offline-limit.tsx';
import styles from './sale.module.css';
import { saleTimeText, TIME_CHANGED_TEXT } from './time-text.ts';
import { ignoreScan, useScanner } from './use-scanner.ts';

/** ไม่เกิน 999,999 บาท */
const MAX_DIGITS = 6;

function applyKey(digits: string, key: KeypadKey): string {
  if (key === 'backspace') return digits.slice(0, -1);
  const next = (digits + key).replace(/^0+/, '');
  return next.length > MAX_DIGITS ? digits : next;
}

type OpenShiftPageProps = {
  database: DeviceDatabase;
  seller: Seller;
  onRenew: () => void;
  /** บิลที่ทำค้างไว้ยังปิดได้แม้ไม่ได้ต่อเน็ตนานหรือค่าสมาชิกหมด จึงต้องเปิดกะได้ด้วย */
  hasCart: boolean;
  onOpened: (shift: OpenShift) => Promise<void>;
  onTabReplaced: () => void;
};

/** ใส่เงินทอนตั้งต้นก่อนขาย ครั้งเดียวต่อกะ */
export function OpenShiftPage(props: OpenShiftPageProps) {
  const { database, seller, hasCart, onRenew, onOpened, onTabReplaced } = props;
  const [digits, setDigits] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const now = useSaleTime();
  const isBusy = useRef(false);
  const lastTap = useRef<MouseEvent | null>(null);
  const status = useSyncStatus(database);
  const membership = useMembership(database);
  // Enter ของเครื่องสแกนต้องไม่กดปุ่มที่เพิ่งแตะ
  useScanner(ignoreScan);
  const openingFloatSatang = Number(digits) * 100;

  const open = async () => {
    if (isBusy.current) return;
    isBusy.current = true;
    setIsSaving(true);
    setError(null);
    try {
      const openedAt = recordTime();
      if (!openedAt) return setError(`ยังไม่ได้เปิดกะ ${TIME_CHANGED_TEXT}`);
      const shift = await openShift(database, {
        openedBy: seller.id,
        openedAt,
        openingFloatSatang,
      });
      // หน้าขายมาแทนที่ปุ่มนี้ทันที การแตะซ้ำจึงอาจไปโดนสินค้า
      if (lastTap.current) ignoreRepeatTap(lastTap.current);
      await onOpened(shift);
    } catch (cause) {
      const code = cause instanceof LocalError ? cause.code : null;
      if (code === 'tab_replaced') return onTabReplaced();
      setError(
        code === 'storage_full'
          ? 'ยังไม่ได้เปิดกะ เพราะพื้นที่ในเครื่องเต็ม ลบไฟล์ที่ไม่ใช้แล้วลองใหม่'
          : 'เปิดกะไม่สำเร็จ ลองใหม่อีกครั้ง ถ้ายังไม่ได้ให้โหลดหน้านี้ใหม่',
      );
    } finally {
      isBusy.current = false;
      setIsSaving(false);
    }
  };

  if (status?.offline.level === 'blocked' && !hasCart) return <OfflineLock status={status} />;
  if (membership?.status === 'blocked' && !hasCart) {
    return <MembershipLock membership={membership} role={seller.role} onRenew={onRenew} />;
  }
  return (
    <div className={styles.message}>
      <Card>
        <div
          className={styles.openShift}
          // รวมการแตะซ้ำระหว่างรอบันทึก การกดด้วยแป้นพิมพ์ได้ detail เป็น 0
          onClickCapture={({ nativeEvent }) => {
            lastTap.current = nativeEvent.detail > 0 ? nativeEvent : null;
          }}
        >
          <h1>เปิดกะ</h1>
          <p>นับเงินทอนในลิ้นชักตอนนี้แล้วใส่ยอด ถ้าไม่มีให้เปิดกะด้วยยอด 0</p>
          <p className={styles.openTime}>
            เวลาที่จะลงในบิล <strong>{saleTimeText(now)}</strong>
          </p>
          <div className={styles.weight}>
            <span>เงินทอนตั้งต้น (บาท)</span>
            <output aria-label="เงินทอนตั้งต้น">{formatBaht(openingFloatSatang)}</output>
          </div>
          <Keypad onKey={(key) => setDigits((now) => applyKey(now, key))} />
          {error && <Notice tone="error">{error}</Notice>}
          <Button variant="next" disabled={isSaving} onClick={open}>
            เปิดกะและเริ่มขาย
          </Button>
        </div>
      </Card>
    </div>
  );
}
