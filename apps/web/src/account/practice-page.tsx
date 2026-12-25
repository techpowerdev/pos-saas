import { useEffect, useState } from 'react';
import { Button, ignoreRepeatTap, Notice } from '../platform/index.ts';
import { type AskOwner, SaleScreen } from '../selling/index.ts';
import {
  canPractice,
  type DeviceDatabase,
  LocalError,
  startPractice,
  syncNow,
  watchShopData,
} from '../sync/index.ts';
import styles from './account.module.css';
import { DatabaseOpening } from './database-opening.tsx';
import { useDeviceDatabase } from './use-device-database.ts';

/** เจ้าของลดได้ไม่จำกัด จึงไม่มีใครต้องขออนุมัติ */
const NO_APPROVAL: AskOwner = async () => null;

type PracticePageProps = {
  title: string;
  sellerId: string;
  discountCapBp: number;
  onEnd: () => void;
};

/** หน้าขายตัวจริงบนฐานข้อมูลลองขาย เต็มจอและไม่มีเมนู จึงออกได้ทางปุ่มจบการลองทางเดียว */
export function PracticePage({ title, sellerId, discountCapBp, onEnd }: PracticePageProps) {
  const { database, failed, retry } = useDeviceDatabase();
  return (
    <div className={styles.page} data-full-screen="">
      <section className={styles.practiceBar} aria-label="กำลังลองขาย">
        <div>
          <strong>กำลังลองขาย</strong>
          <span>ไม่นับยอด ไม่ส่งขึ้นระบบ</span>
        </div>
        <Button
          size="small"
          onClick={({ nativeEvent }) => {
            // เมนูของเจ้าของขึ้นมาแทนที่ปุ่มนี้
            ignoreRepeatTap(nativeEvent);
            onEnd();
          }}
        >
          จบการลอง
        </Button>
      </section>
      <main className={styles.pageBody} aria-label={title}>
        {database ? (
          <PracticeSale real={database} sellerId={sellerId} discountCapBp={discountCapBp} />
        ) : (
          <DatabaseOpening failed={failed} onRetry={retry} what="การลองขาย" />
        )}
      </main>
    </div>
  );
}

type PracticeSaleProps = Pick<PracticePageProps, 'sellerId' | 'discountCapBp'> & {
  real: DeviceDatabase;
};
type State =
  | { name: 'waiting' | 'preparing' }
  | { name: 'ready'; database: DeviceDatabase }
  | { name: 'failed'; message: string };

function failureText(error: unknown): string {
  const code = error instanceof LocalError ? error.code : null;
  if (code === 'practice_elsewhere') {
    return 'กำลังลองขายอยู่ในอีกแท็บ จบการลองที่แท็บนั้นก่อนแล้วลองใหม่';
  }
  const advice = code === 'storage_full' ? 'พื้นที่ในเครื่องเต็ม ลบไฟล์ที่ไม่ใช้แล้วลองใหม่ ' : '';
  return `เปิดการลองขายไม่ได้ ${advice}ข้อมูลจริงของร้านไม่เปลี่ยน`;
}

function PracticeSale({ real, sellerId, discountCapBp }: PracticeSaleProps) {
  const isReady = usePracticeReady(real);
  const [state, setState] = useState<State>({ name: 'preparing' });
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` คือการกดลองใหม่
  useEffect(() => {
    if (!isReady) return;
    let end = () => {};
    let isCurrent = true;
    setState({ name: 'preparing' });
    startPractice(real, sellerId).then(
      (practice) => {
        if (!isCurrent) return practice.end();
        end = practice.end;
        setState({ name: 'ready', database: practice.database });
      },
      (error) => isCurrent && setState({ name: 'failed', message: failureText(error) }),
    );
    return () => {
      isCurrent = false;
      end();
    };
  }, [real, sellerId, isReady, attempt]);

  if (!isReady) {
    return (
      <div className={styles.practiceMessage}>
        <Notice icon="cloud">กำลังรับข้อมูลร้าน ต่อเน็ตไว้ ได้ครบแล้วหน้าลองขายจะเปิดเอง</Notice>
      </div>
    );
  }
  if (state.name === 'failed') {
    return (
      <div className={styles.practiceMessage}>
        <Notice tone="error">{state.message}</Notice>
        <Button onClick={() => setAttempt((now) => now + 1)}>ลองใหม่</Button>
      </div>
    );
  }
  if (state.name !== 'ready') {
    return (
      <p className={styles.practiceMessage} role="status">
        กำลังเตรียมหน้าลองขาย
      </p>
    );
  }
  return (
    <SaleScreen
      database={state.database}
      seller={{ id: sellerId, role: 'owner', discountCapBp }}
      askOwner={NO_APPROVAL}
      onRenew={() => {}}
    />
  );
}

/** จริงเมื่อเครื่องนี้มีสินค้าให้ลองขายแล้ว ระหว่างนั้นขอข้อมูลร้านให้เอง */
function usePracticeReady(real: DeviceDatabase): boolean {
  const [isReady, setIsReady] = useState(false);
  useEffect(() => {
    let isCurrent = true;
    const check = async () => {
      const ready = await canPractice(real).catch(() => false);
      if (isCurrent && ready) setIsReady(true);
      return ready;
    };
    void check().then((ready) => {
      if (!ready) void syncNow();
    });
    const stop = watchShopData(real, check, () => {});
    return () => {
      isCurrent = false;
      stop();
    };
  }, [real]);
  return isReady;
}
