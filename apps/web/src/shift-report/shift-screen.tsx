import type { ShiftDifferenceReason } from '@pos/core';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Button, formatBaht, ignoreRepeatTap, Notice } from '../platform/index.ts';
import { ignoreScan, SaleTabGate, settleCart, useScanner } from '../selling/index.ts';
import {
  CASH_KIND_NAMES,
  type CashMoveRequest,
  type ClosedShift,
  closeShift,
  confirmCount,
  type DeviceDatabase,
  hasCashMovement,
  LocalError,
  type LocalErrorCode,
  readClosedShift,
  readHeldBills,
  readLatestClosedShift,
  readPayments,
  readShift,
  recordCashMovement,
  type ShiftReport,
  useCashMovements,
} from '../sync/index.ts';
import { CashMovePage, type CashMoveValues } from './cash-move-page.tsx';
import { CashMovementsCard } from './cash-movements.tsx';
import { ClosedShiftPage } from './closed-shift-page.tsx';
import { type CashCounts, CountPage } from './count-page.tsx';
import { ResultPage } from './result-page.tsx';
import styles from './shift.module.css';

type View =
  | { name: 'loading' | 'no-shift' }
  | { name: 'failed'; code: LocalErrorCode }
  /** บิลที่ยังไม่จบจะข้ามไปอยู่กะของคนถัดไปไม่ได้ */
  | { name: 'blocked'; shiftId: string; heldBills: number; cartLines: number; hasPayments: boolean }
  | { name: 'count' | 'cash-move'; shiftId: string }
  | { name: 'result'; shiftId: string; closeId: string; countedSatang: number; report: ShiftReport }
  | { name: 'closed'; closed: ClosedShift };

const codeOf = (error: unknown): LocalErrorCode =>
  error instanceof LocalError ? error.code : 'storage_failed';

const UNREADABLE =
  'อ่านบิลหรือเงินเข้า-ออกบางรายการในเครื่องไม่ได้ จึงยังคิดยอดไม่ได้ อย่าลบแอปหรือล้างข้อมูล ติดต่อผู้ดูแลระบบ';

function errorText(code: LocalErrorCode, failed: string): string {
  switch (code) {
    case 'invalid_data':
      return UNREADABLE;
    case 'storage_full':
      return `${failed} เพราะพื้นที่ในเครื่องเต็ม ลบไฟล์ที่ไม่ใช้แล้วลองอีกครั้ง`;
    case 'device_replaced':
    case 'not_enrolled':
      return `${failed} เครื่องนี้ถูกเปลี่ยนการจับคู่แล้ว โหลดหน้านี้ใหม่`;
    default:
      return `${failed} เพราะบันทึกลงเครื่องไม่สำเร็จ ลองอีกครั้ง`;
  }
}

async function load(database: DeviceDatabase, isResumed: boolean): Promise<View> {
  const cart = await settleCart(database, isResumed);
  const [shift, heldBills, payments] = await Promise.all([
    readShift(database),
    readHeldBills(database),
    readPayments(database),
  ]);
  if (!shift) {
    const closed = await readLatestClosedShift(database);
    return closed ? { name: 'closed', closed } : { name: 'no-shift' };
  }
  const blocked = {
    heldBills: heldBills.length,
    cartLines: cart.lines.length,
    hasPayments: payments.length > 0,
  };
  if (blocked.heldBills || blocked.cartLines || blocked.hasPayments) {
    return { name: 'blocked', shiftId: shift.id, ...blocked };
  }
  return { name: 'count', shiftId: shift.id };
}

type ShiftScreenProps = {
  database: DeviceDatabase;
  sellerId: string;
  /** ไปหน้าขาย ซึ่งเปิดกะใหม่ให้เองเมื่อไม่มีกะ */
  onSell: () => void;
};

/** เงินเข้า-ออก นับเงิน และปิดกะ ใช้ข้อมูลในเครื่องเท่านั้น จึงทำได้แม้ไม่ได้ต่อเน็ตนาน */
export function ShiftScreen(props: ShiftScreenProps) {
  return (
    <SaleTabGate database={props.database}>
      {(tab) => <LoadedShift {...props} {...tab} />}
    </SaleTabGate>
  );
}

type LoadedShiftProps = ShiftScreenProps & { isResumed: boolean; onTabReplaced: () => void };

function LoadedShift(props: LoadedShiftProps) {
  const { database, sellerId, onSell, isResumed, onTabReplaced } = props;
  const [view, setView] = useState<View>({ name: 'loading' });
  const [counts, setCounts] = useState<CashCounts>({});
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const working = useRef(false);
  const lastTap = useRef<MouseEvent | null>(null);
  /** คงเดิมจนรู้ว่าบันทึกแล้ว ลองซ้ำจึงไม่นับเพิ่ม */
  const countId = useRef(crypto.randomUUID());
  const movements = useCashMovements(database);
  /** รายการที่ยังไม่รู้ว่าบันทึกแล้วหรือยัง ลองซ้ำด้วยรหัสและเวลาเดิมจึงไม่ได้สองรายการ */
  const [unconfirmed, setUnconfirmed] = useState<CashMoveRequest | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  useScanner(ignoreScan);

  /** ปุ่มของหน้าใหม่อยู่ที่เดิม การแตะซ้ำจึงต้องไม่ไปกด */
  const show = useCallback((next: View, message: string | null = null) => {
    if (lastTap.current) ignoreRepeatTap(lastTap.current);
    lastTap.current = null;
    setError(message);
    setView(next);
  }, []);
  const reload = useCallback(async () => {
    show(
      await load(database, isResumed).catch((cause) => ({ name: 'failed', code: codeOf(cause) })),
    );
  }, [database, isResumed, show]);
  useEffect(() => {
    void reload();
  }, [reload]);

  const once = async (work: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setIsBusy(true);
    setError(null);
    try {
      await work();
    } finally {
      working.current = false;
      setIsBusy(false);
    }
  };
  const fail = (code: LocalErrorCode, failed: string) => {
    if (code === 'tab_replaced') return onTabReplaced();
    if (code === 'bills_left' || code === 'no_shift') return reload();
    setError(errorText(code, failed));
  };

  const confirm = (shiftId: string, countedSatang: number) =>
    once(async () => {
      try {
        const id = countId.current;
        const { report } = await confirmCount(database, { id, shiftId, countedSatang });
        countId.current = crypto.randomUUID();
        show({ name: 'result', shiftId, closeId: crypto.randomUUID(), countedSatang, report });
      } catch (cause) {
        await fail(codeOf(cause), 'ยังไม่ได้บันทึกยอดที่นับ');
      }
    });

  const close = (result: View & { name: 'result' }, reason: ShiftDifferenceReason | null) =>
    once(async () => {
      const { shiftId, closeId: opId, countedSatang, report } = result;
      const request = {
        opId,
        shiftId,
        closedBy: sellerId,
        closedAt: new Date().toISOString(),
        countedSatang,
        expectedSatang: report.expectedSatang,
        reason,
      };
      const failure = await closeShift(database, request).then(() => null, codeOf);
      if (failure === 'tab_replaced') return onTabReplaced();
      // เบราว์เซอร์อาจบอกว่าล้มทั้งที่บันทึกแล้ว จึงดูในเครื่องก่อนบอกผล
      const closed = await readClosedShift(database, opId).catch(() => 'unreadable' as const);
      if (closed === 'unreadable') {
        setError('ยังไม่แน่ใจว่าปิดกะแล้วหรือยัง กดปิดกะอีกครั้งเพื่อตรวจ');
      } else if (closed) {
        show({ name: 'closed', closed });
      } else if (failure === null) {
        await reload();
      } else if (failure === 'amount_changed') {
        show({ name: 'count', shiftId }, 'ยังไม่ได้ปิดกะ ยอดที่ควรมีเปลี่ยนไป ยืนยันยอดที่นับอีกครั้ง');
      } else {
        await fail(failure, 'ยังไม่ได้ปิดกะ');
      }
    });

  const saveCashMove = (shiftId: string, values: CashMoveValues) =>
    once(async () => {
      const request = unconfirmed ?? {
        ...values,
        shiftId,
        staffId: sellerId,
        opId: crypto.randomUUID(),
        movementId: crypto.randomUUID(),
        occurredAt: new Date().toISOString(),
      };
      const failure = await recordCashMovement(database, request).then(() => null, codeOf);
      if (failure === 'tab_replaced') return onTabReplaced();
      // เบราว์เซอร์อาจบอกว่าล้มทั้งที่บันทึกแล้ว จึงดูในเครื่องก่อนบอกผล
      const isSaved =
        failure === null || (await hasCashMovement(database, request.opId).catch(() => null));
      setUnconfirmed(isSaved === null ? request : null);
      if (isSaved === null) {
        setError('ยังไม่แน่ใจว่าบันทึกแล้วหรือยัง กดบันทึกอีกครั้งเพื่อตรวจ จะไม่ได้รายการซ้ำ');
      } else if (isSaved) {
        const { kind, amountSatang } = request;
        setSavedMessage(`บันทึก${CASH_KIND_NAMES[kind]} ${formatBaht(amountSatang)} แล้ว`);
        await reload();
      } else if (failure) {
        await fail(failure, 'ยังไม่ได้บันทึกเงินเข้า-ออก');
      }
    });
  const movementsCard = (shiftId: string) => (
    <CashMovementsCard
      movements={movements}
      message={savedMessage}
      isBusy={isBusy}
      onRecord={() => {
        setSavedMessage(null);
        show({ name: 'cash-move', shiftId });
      }}
    />
  );

  const page = (): ReactNode => {
    switch (view.name) {
      case 'loading':
        return <p className={styles.page}>กำลังเปิดหน้ากะ</p>;
      case 'failed':
        return (
          <div className={styles.page}>
            <Notice tone="error">
              {view.code === 'invalid_data'
                ? UNREADABLE
                : 'อ่านข้อมูลในเครื่องไม่สำเร็จ ข้อมูลยังอยู่ ลองใหม่อีกครั้ง'}
            </Notice>
            <Button onClick={view.code === 'tab_replaced' ? onTabReplaced : reload}>ลองใหม่</Button>
          </div>
        );
      case 'no-shift':
        return (
          <div className={styles.page}>
            <h1>ยังไม่มีกะที่เปิดอยู่</h1>
            <p>เปิดกะที่หน้าขายก่อน แล้วกลับมานับเงินตอนเลิกขาย</p>
            <Button variant="next" onClick={onSell}>
              ไปหน้าขาย
            </Button>
          </div>
        );
      case 'blocked':
        return <Blocked {...view} movements={movementsCard(view.shiftId)} onSell={onSell} />;
      case 'count':
        return (
          <CountPage
            counts={counts}
            onChange={setCounts}
            isBusy={isBusy}
            error={error}
            movements={movementsCard(view.shiftId)}
            onConfirm={(countedSatang) => confirm(view.shiftId, countedSatang)}
          />
        );
      case 'cash-move':
        return (
          <CashMovePage
            isBusy={isBusy}
            error={error}
            isUnconfirmed={unconfirmed !== null}
            onBack={() => {
              setUnconfirmed(null);
              void reload();
            }}
            onSave={(values) => saveCashMove(view.shiftId, values)}
          />
        );
      case 'result':
        return (
          <ResultPage
            report={view.report}
            countedSatang={view.countedSatang}
            isBusy={isBusy}
            error={error}
            onRecount={() => show({ name: 'count', shiftId: view.shiftId })}
            onClose={(reason) => close(view, reason)}
          />
        );
      case 'closed':
        return <ClosedShiftPage closed={view.closed} onOpenNew={onSell} />;
    }
  };
  return (
    <div
      onClickCapture={({ nativeEvent }) => {
        // การกดด้วยแป้นพิมพ์ได้ detail เป็น 0
        lastTap.current = nativeEvent.detail > 0 ? nativeEvent : null;
      }}
    >
      {page()}
    </div>
  );
}

type BlockedProps = {
  heldBills: number;
  cartLines: number;
  hasPayments: boolean;
  movements: ReactNode;
  onSell: () => void;
};

const Blocked = ({ heldBills, cartLines, hasPayments, movements, onSell }: BlockedProps) => (
  <div className={styles.page}>
    {movements}
    <h1>ยังปิดกะไม่ได้</h1>
    {heldBills > 0 && (
      <Notice tone="error">
        <strong>มีบิลที่พักไว้ {heldBills} บิล</strong>
        <p>ขายต่อหรือลบให้หมดก่อน</p>
      </Notice>
    )}
    {(cartLines > 0 || hasPayments) && (
      <Notice tone="error">
        <strong>มีบิลที่ทำอยู่ {cartLines} รายการ</strong>
        <p>
          {hasPayments
            ? 'รับเงินไว้บางส่วนแล้ว รับให้ครบ หรือลบยอดที่รับแล้วลบรายการออกก่อน'
            : 'ขายให้จบหรือลบรายการออกก่อน'}
        </p>
      </Notice>
    )}
    <Button variant="next" onClick={onSell}>
      ไปหน้าขาย
    </Button>
  </div>
);
