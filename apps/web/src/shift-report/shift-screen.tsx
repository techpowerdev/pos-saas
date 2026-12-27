import type { ShiftDifferenceReason } from '@pos/core';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Button, formatBaht, ignoreRepeatTap, Notice } from '../platform/index.ts';
import {
  ignoreScan,
  SaleTabGate,
  settleCart,
  TIME_CHANGED_TEXT,
  useScanner,
} from '../selling/index.ts';
import {
  CASH_KIND_NAMES,
  type CashMovement,
  type CashMoveRequest,
  type ClosedShift,
  closeShift,
  confirmCount,
  type DeviceDatabase,
  hasCashMovement,
  LocalError,
  type LocalErrorCode,
  type OpenTicket,
  readCashMovements,
  readClosedShift,
  readHeldBills,
  readLatestClosedShift,
  readPayments,
  readShift,
  readTables,
  recordCashMovement,
  recordTime,
  type ShiftReport,
  useIsOrderOnly,
} from '../sync/index.ts';
import { CashMovePage, type CashMoveValues } from './cash-move-page.tsx';
import { CashMovementsCard } from './cash-movements.tsx';
import { ClosedShiftPage } from './closed-shift-page.tsx';
import { type CashCounts, CountPage } from './count-page.tsx';
import { OpenTablesPage } from './open-tables-page.tsx';
import { ResultPage } from './result-page.tsx';
import styles from './shift.module.css';

type Unfinished = {
  heldBills: number;
  tables: number;
  /** โต๊ะที่มีรอบยังไม่สั่ง เครื่องอื่นไม่เห็นรอบนั้น */
  unordered: number;
  cartLines: number;
  hasPayments: boolean;
};
type View =
  | { name: 'loading' | 'no-shift' }
  | { name: 'failed'; code: LocalErrorCode }
  /** บิลที่ยังไม่จบจะข้ามไปอยู่กะของคนถัดไปไม่ได้ */
  | ({ name: 'blocked'; shiftId: string } & Unfinished)
  /** จุดอื่นคิดเงินโต๊ะที่เปิดอยู่ต่อได้ */
  | { name: 'open-tables'; shiftId: string; tickets: OpenTicket[]; payAt: string[] }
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
  const [shift, heldBills, { tickets, payAt }, payments] = await Promise.all([
    readShift(database),
    readHeldBills(database),
    readTables(database),
    readPayments(database),
  ]);
  if (!shift) {
    const closed = await readLatestClosedShift(database);
    return closed ? { name: 'closed', closed } : { name: 'no-shift' };
  }
  const blocked = {
    heldBills: heldBills.length,
    // คนที่ปิดกะต้องไม่เห็นว่าปิดได้ แล้วตัวบันทึกในเครื่องไม่ยอม (canLeaveTables)
    tables: payAt.length === 0 ? tickets.length : 0,
    unordered: tickets.filter(({ draft }) => draft.length > 0).length,
    cartLines: cart.lines.length,
    hasPayments: payments.length > 0,
  };
  if (Object.values(blocked).some(Boolean)) {
    return { name: 'blocked', shiftId: shift.id, ...blocked };
  }
  if (tickets.length > 0) return { name: 'open-tables', shiftId: shift.id, tickets, payAt };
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
  /** แท็บนี้เป็นแท็บเดียวที่บันทึกได้ จึงอ่านใหม่เฉพาะตอนเปิดหน้าและหลังบันทึก */
  const [movements, setMovements] = useState<CashMovement[] | null>(null);
  /** รายการที่ยังไม่รู้ว่าบันทึกแล้วหรือยัง ลองซ้ำด้วยรหัสและเวลาเดิมจึงไม่ได้สองรายการ */
  const [unconfirmed, setUnconfirmed] = useState<CashMoveRequest | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const isOrderOnly = useIsOrderOnly(database);
  useScanner(ignoreScan);

  /** ปุ่มของหน้าใหม่อยู่ที่เดิม การแตะซ้ำจึงต้องไม่ไปกด */
  const show = useCallback((next: View, message: string | null = null) => {
    if (lastTap.current) ignoreRepeatTap(lastTap.current);
    lastTap.current = null;
    setError(message);
    setView(next);
  }, []);
  const reload = useCallback(async () => {
    const next = await load(database, isResumed).catch(
      (cause): View => ({ name: 'failed', code: codeOf(cause) }),
    );
    setMovements(await readCashMovements(database).catch(() => null));
    show(next);
  }, [database, isResumed, show]);
  useEffect(() => {
    void reload();
  }, [reload]);
  // หน้าก่อนอาจเลื่อนลงไปแล้ว ผลของการบันทึกอยู่ด้านบน
  // biome-ignore lint/correctness/useExhaustiveDependencies: เลื่อนทุกครั้งที่เปลี่ยนหน้า
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view]);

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
      const closedAt = recordTime();
      if (!closedAt) return setError(`ยังไม่ได้ปิดกะ ${TIME_CHANGED_TEXT}`);
      const request = {
        opId,
        shiftId,
        closedBy: sellerId,
        closedAt,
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

  /** `null` คือตรวจไม่ได้ ยังไม่รู้ว่าบันทึกแล้วหรือยัง */
  const checkSaved = ({ opId }: CashMoveRequest) =>
    hasCashMovement(database, opId).catch(() => null);
  const finishCashMove = async ({ kind, amountSatang }: CashMoveRequest) => {
    setUnconfirmed(null);
    setSavedMessage(`บันทึก${CASH_KIND_NAMES[kind]} ${formatBaht(amountSatang)} แล้ว`);
    await reload();
  };
  const saveCashMove = (shiftId: string, values: CashMoveValues) =>
    once(async () => {
      const occurredAt = unconfirmed?.occurredAt ?? recordTime();
      if (!occurredAt) return setError(`ยังไม่ได้บันทึกเงินเข้า-ออก ${TIME_CHANGED_TEXT}`);
      const request = unconfirmed ?? {
        ...values,
        shiftId,
        staffId: sellerId,
        opId: crypto.randomUUID(),
        movementId: crypto.randomUUID(),
        occurredAt,
      };
      const failure = await recordCashMovement(database, request).then(() => null, codeOf);
      if (failure === 'tab_replaced') return onTabReplaced();
      // เบราว์เซอร์อาจบอกว่าล้มทั้งที่บันทึกแล้ว จึงดูในเครื่องก่อนบอกผล
      const isSaved = failure === null || (await checkSaved(request));
      if (isSaved) return finishCashMove(request);
      setUnconfirmed(isSaved === null ? request : null);
      if (isSaved === null) {
        setError('ยังไม่แน่ใจว่าบันทึกแล้วหรือยัง กดบันทึกอีกครั้งเพื่อตรวจ จะไม่ได้รายการซ้ำ');
      } else if (failure) {
        await fail(failure, 'ยังไม่ได้บันทึกเงินเข้า-ออก');
      }
    });
  /** ออกโดยไม่รู้ผลไม่ได้ เพราะคนขายจะบันทึกรายการเดิมเป็นรายการใหม่ */
  const leaveCashMove = () =>
    once(async () => {
      const isSaved = unconfirmed && (await checkSaved(unconfirmed));
      if (unconfirmed && isSaved) return finishCashMove(unconfirmed);
      if (unconfirmed && isSaved === null) {
        return setError('ยังไม่แน่ใจว่าบันทึกแล้วหรือยัง กดกลับหรือบันทึกอีกครั้งเพื่อตรวจ');
      }
      setUnconfirmed(null);
      await reload();
    });
  const movementsCard = (shiftId: string) => (
    <CashMovementsCard
      movements={movements}
      message={savedMessage}
      isBusy={isBusy}
      onRetry={() => once(reload)}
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
      case 'open-tables':
        return (
          <OpenTablesPage
            {...view}
            movements={movementsCard(view.shiftId)}
            onBack={onSell}
            onCount={() => show({ name: 'count', shiftId: view.shiftId })}
          />
        );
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
            onBack={leaveCashMove}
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
        return <ClosedShiftPage closed={view.closed} isOrderOnly={isOrderOnly} onSell={onSell} />;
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

type BlockedProps = Unfinished & {
  movements: ReactNode;
  onSell: () => void;
};

const Blocked = ({
  heldBills,
  tables,
  unordered,
  cartLines,
  hasPayments,
  movements,
  onSell,
}: BlockedProps) => (
  <div className={styles.page}>
    {movements}
    <h1>ยังปิดกะไม่ได้</h1>
    {heldBills > 0 && (
      <Notice tone="error">
        <strong>มีบิลที่พักไว้ {heldBills} บิล</strong>
        <p>ขายต่อหรือลบให้หมดก่อน</p>
      </Notice>
    )}
    {tables > 0 && (
      <Notice tone="error">
        <strong>มีโต๊ะที่ยังไม่คิดเงิน {tables} โต๊ะ</strong>
        <p>คิดเงินหรือยกเลิกให้หมดก่อน</p>
      </Notice>
    )}
    {tables === 0 && unordered > 0 && (
      <Notice tone="error">
        <strong>มีโต๊ะที่ยังไม่ได้กดสั่ง {unordered} โต๊ะ</strong>
        <p>เครื่องอื่นไม่เห็นรายการนั้น กดสั่งหรือลบออกก่อน</p>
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
