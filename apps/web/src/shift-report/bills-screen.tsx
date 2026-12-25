import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Button, ignoreRepeatTap, Notice } from '../platform/index.ts';
import {
  type AskOwner,
  ignoreScan,
  SaleTabGate,
  settleCart,
  useScanner,
} from '../selling/index.ts';
import {
  type DeviceDatabase,
  type LocalRefund,
  type OpenShift,
  useBill,
  useOpenShift,
} from '../sync/index.ts';
import { BillList } from './bill-list.tsx';
import { BillPage } from './bill-page.tsx';
import styles from './bills.module.css';
import { RefundDone } from './refund-done.tsx';
import { RefundPage } from './refund-page.tsx';
import { type RefundState, useRefund } from './use-refund.ts';

type View =
  | { name: 'list' }
  | { name: 'bill' | 'refund'; orderId: string }
  | { name: 'done'; orderId: string; refund: LocalRefund };

type BillsScreenProps = {
  /** หน้านี้ไม่เปิดฐานข้อมูลเอง */
  database: DeviceDatabase;
  sellerId: string;
  askOwner: AskOwner;
  /** ไปหน้าขาย ซึ่งเปิดกะให้เองเมื่อไม่มีกะ */
  onSell: () => void;
};

/** บิลของเครื่องนี้และการคืนเงิน ใช้ข้อมูลในเครื่องเท่านั้น จึงทำได้แม้ไม่ได้ต่อเน็ตนานหรือค่าสมาชิกหมด */
export function BillsScreen(props: BillsScreenProps) {
  return (
    <SaleTabGate database={props.database}>
      {(tab) => <LoadedBills {...props} {...tab} />}
    </SaleTabGate>
  );
}

type LoadedBillsProps = BillsScreenProps & { isResumed: boolean; onTabReplaced: () => void };

function LoadedBills(props: LoadedBillsProps) {
  const { database, sellerId, askOwner, onSell, isResumed, onTabReplaced } = props;
  const [view, setView] = useState<View>({ name: 'list' });
  const lastTap = useRef<MouseEvent | null>(null);
  const shift = useOpenShift(database);
  useScanner(ignoreScan);
  // แท็บนี้ได้สิทธิ์ขายแล้ว บิลที่ทำค้างไว้ต้องเก็บหรือทิ้งแบบเดียวกับหน้าขาย เก็บไม่ได้ก็ยังดูบิลได้
  useEffect(() => {
    settleCart(database, isResumed).catch(() => {});
  }, [database, isResumed]);

  /** ปุ่มของหน้าใหม่อยู่ที่เดิม การแตะซ้ำจึงต้องไม่ไปกด */
  const show = useCallback((next: View) => {
    if (lastTap.current) ignoreRepeatTap(lastTap.current);
    lastTap.current = null;
    setView(next);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: เลื่อนทุกครั้งที่เปลี่ยนหน้า
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view]);

  const refundState = useRefund({
    database,
    sellerId,
    askOwner,
    onSaved: (refund) => show({ name: 'done', orderId: refund.orderId, refund }),
    onTabReplaced,
  });
  const openId = view.name === 'list' ? null : view.orderId;

  const page = (): ReactNode => {
    switch (view.name) {
      case 'list':
        return <p className={styles.detail}>เลือกบิลเพื่อดูรายการหรือคืนเงิน</p>;
      case 'done':
        return (
          <RefundDone
            database={database}
            refund={view.refund}
            onDone={() => show({ name: 'list' })}
          />
        );
      default:
        return (
          <OpenBill
            key={view.orderId}
            database={database}
            orderId={view.orderId}
            isRefunding={view.name === 'refund'}
            shift={shift}
            refundState={refundState}
            onSell={onSell}
            onShow={(name) => {
              refundState.clearError();
              show(name === 'list' ? { name } : { name, orderId: view.orderId });
            }}
          />
        );
    }
  };
  return (
    <div
      className={styles.screen}
      data-open={view.name === 'list' ? undefined : ''}
      onClickCapture={({ nativeEvent }) => {
        // การกดด้วยแป้นพิมพ์ได้ detail เป็น 0
        lastTap.current = nativeEvent.detail > 0 ? nativeEvent : null;
      }}
    >
      <section className={styles.listPane} aria-label="รายการบิล">
        <BillList
          database={database}
          openId={openId}
          isLocked={refundState.isBusy || refundState.isUncertain}
          onOpen={(orderId) => {
            refundState.clearError();
            show({ name: 'bill', orderId });
          }}
        />
      </section>
      <section className={styles.openPane} aria-label="บิลที่เลือก">
        {page()}
      </section>
    </div>
  );
}

type OpenBillProps = {
  database: DeviceDatabase;
  orderId: string;
  isRefunding: boolean;
  /** `null` คือยังไม่เปิดกะ */
  shift: OpenShift | null;
  refundState: RefundState;
  onSell: () => void;
  onShow: (name: 'list' | 'bill' | 'refund') => void;
};

function OpenBill(props: OpenBillProps) {
  const { database, orderId, isRefunding, shift, refundState, onSell, onShow } = props;
  const { result, retry } = useBill(database, orderId);
  if (result === 'loading') return <p role="status">กำลังเปิดบิล</p>;
  if (result === 'failed') {
    return (
      <div className={styles.side}>
        <Notice tone="error">
          เปิดบิลนี้ไม่ได้ เพราะอ่านบิลหรือใบคืนเงินบางใบในเครื่องไม่ได้ ข้อมูลยังอยู่ อย่าลบแอปหรือล้างข้อมูล
        </Notice>
        <Button onClick={retry}>ลองใหม่</Button>
        <Button onClick={() => onShow('list')}>กลับไปรายการบิล</Button>
      </div>
    );
  }
  const bill = result.value;
  if (!bill) {
    return (
      <div className={styles.side}>
        <Notice>บิลนี้ไม่อยู่ในเครื่องแล้ว เครื่องเก็บบิลที่ส่งแล้วไว้ราว 30 วัน</Notice>
        <Button onClick={() => onShow('list')}>กลับไปรายการบิล</Button>
      </div>
    );
  }
  if (isRefunding && shift) {
    return (
      <RefundPage
        bill={bill}
        shiftId={shift.id}
        state={refundState}
        onBack={() => onShow('bill')}
      />
    );
  }
  return (
    <BillPage
      database={database}
      bill={bill}
      hasShift={shift !== null}
      onBack={() => onShow('list')}
      onRefund={() => onShow('refund')}
      onSell={onSell}
    />
  );
}
