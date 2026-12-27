import { type TicketClaim, tableLabel } from '@pos/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type CancelRequest,
  type MoveRequest,
  type PayPlan,
  TablesBoard,
} from '../restaurant/index.ts';
import {
  type Cart,
  type CartPayment,
  type CartTable,
  cancelOrdered,
  claimTicket,
  EMPTY_CART,
  forgetLostMove,
  hasMovedTable,
  hasTicketCancel,
  moveTable,
  type OpenTicket,
  openTable,
  readCartTable,
  readPayments,
  readTables,
  SyncPill,
  saleTimeIso,
  useLiveRead,
  useMembership,
  useSyncStatus,
  useWatchedTickets,
  withClaimLock,
} from '../sync/index.ts';
import { SwitchFailedDialog } from './held-bills.tsx';
import { MembershipNotice } from './membership-limit.tsx';
import { OfflineNotice } from './offline-limit.tsx';
import styles from './sale.module.css';
import { SalePage, type SalePageProps } from './sale-page.tsx';
import { useBillSwitch } from './use-bill-switch.ts';
import { loadCart, settleCart } from './use-saved-cart.ts';
import { useVatRate } from './vat-rate.ts';

type SaleFloorProps = Omit<SalePageProps, 'table' | 'isNewTable' | 'onTables' | 'people'> & {
  savedTable: CartTable | null;
  hasTables: boolean;
  /** เครื่องนี้สั่งและยกเลิกได้ แต่ไม่มีหน้ารับเงิน */
  isOrderOnly: boolean;
};

/** บิลที่ขึ้นจออยู่ `visit` เปลี่ยนทุกครั้งที่เปลี่ยนบิล หน้าขายจึงเริ่มใหม่จากบิลนั้น */
type Selling = {
  name: 'sale';
  visit: number;
  cart: Cart;
  payments: readonly CartPayment[];
  table: CartTable | null;
  isNewTable: boolean;
  /** สั่งเพิ่มแล้วส่วนลดที่ใส่ไว้จะหาย ต้องบอกคนขาย */
  hadDiscount: boolean;
  /** จำนวนคนที่หารเท่ากัน */
  people: number | null;
};
type OpenedTable = { ticketId: string; tableName: string };
/** `splitting` คือโต๊ะที่เพิ่งคิดเงินไปบางส่วน และจะแยกบิลคนต่อไป */
type Place = Selling | { name: 'tables'; message: string | null; splitting: OpenedTable | null };

const DISCOUNT_CLEARED = 'ส่วนลดที่ใส่ไว้ถูกล้าง ให้ใส่ใหม่ตอนคิดเงิน';

const hasDiscount = ({ bill }: Pick<OpenTicket, 'bill'>) =>
  bill !== null && (bill.discount !== null || bill.lines.some(({ discount }) => discount));

/** เลือกว่าจะเห็นหน้าโต๊ะหรือหน้าขาย ร้านที่ไม่ใช้โต๊ะได้หน้าขายเสมอ */
export function SaleFloor(props: SaleFloorProps) {
  const { savedTable, hasTables, isOrderOnly, savedCart, savedPayments, ...sale } = props;
  const [place, setPlace] = useState<Place>(() =>
    // บิลหน้าร้านที่ทำค้างต้องเห็นก่อน เว้นแต่เครื่องนี้รับเงินไม่ได้
    hasTables && !savedTable && (isOrderOnly || savedCart.lines.length === 0)
      ? { name: 'tables', message: null, splitting: null }
      : {
          ...{ name: 'sale', visit: 0, cart: savedCart, payments: savedPayments },
          ...{ table: savedTable, isNewTable: false, hadDiscount: false },
          people: null,
        },
  );

  if (place.name === 'tables') {
    return (
      <Tables
        {...sale}
        isOrderOnly={isOrderOnly}
        message={place.message}
        splitting={place.splitting}
        onSell={(next) => setPlace({ name: 'sale', visit: performance.now(), ...next })}
      />
    );
  }
  const { visit, cart, payments, table, isNewTable, hadDiscount, people } = place;
  return (
    <SalePage
      key={visit}
      {...sale}
      savedCart={cart}
      savedPayments={payments}
      table={table}
      isNewTable={isNewTable}
      people={people}
      onTables={
        hasTables || table
          ? (message, splitting = null) =>
              setPlace({
                name: 'tables',
                message: message && hadDiscount ? `${message} ${DISCOUNT_CLEARED}` : message,
                splitting,
              })
          : null
      }
    />
  );
}

type TablesProps = Omit<
  SaleFloorProps,
  'savedTable' | 'hasTables' | 'savedCart' | 'savedPayments'
> & {
  message: string | null;
  splitting: OpenedTable | null;
  onSell: (next: Omit<Selling, 'name' | 'visit'>) => void;
};

function Tables(props: TablesProps) {
  const { database, seller, onRenew, onTabReplaced, onSell } = props;
  const vatRateBp = useVatRate(props.tax);
  const read = useCallback(() => readTables(database), [database]);
  const { result, retry } = useLiveRead(read);
  useWatchedTickets(true);
  const [message, setMessage] = useState(props.message);
  /** โต๊ะที่เปิดดูอยู่ ชื่อใช้บอกเมื่อเครื่องอื่นทำให้โต๊ะว่าง */
  const [selected, setSelected] = useState<OpenedTable | null>(props.splitting);
  const [isClaiming, setIsClaiming] = useState(false);
  const [unchecked, setUnchecked] = useState<PayPlan | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  const billSwitch = useBillSwitch(database, onTabReplaced);
  const status = useSyncStatus(database);
  const membership = useMembership(database);
  const isOffline = status?.offline.level === 'blocked';
  const isBlocked = isOffline || membership?.status === 'blocked';

  const isShown = useRef(true);
  useEffect(() => {
    isShown.current = true;
    return () => {
      isShown.current = false;
    };
  }, []);

  const tickets = typeof result === 'object' ? result.value.tickets : null;
  const { isRunning } = billSwitch;
  useEffect(() => {
    // เครื่องนี้กำลังย้ายโต๊ะนั้นเอง
    if (isRunning) return;
    if (!selected || !tickets || tickets.some(({ ids }) => ids.includes(selected.ticketId))) return;
    setSelected(null);
    setUnchecked(null);
    setMessage((now) => now ?? `${tableLabel(selected.tableName)} คิดเงินหรือยกเลิกที่เครื่องอื่นแล้ว`);
  }, [selected, tickets, isRunning]);

  const sellAtCounter = useCallback(async () => {
    try {
      const cart = await loadCart(database);
      const payments = await readPayments(database);
      onSell({ cart, payments, table: null, isNewTable: false, hadDiscount: false, people: null });
    } catch {
      setHasFailed(true);
    }
  }, [database, onSell]);

  const open = (
    table: { id: string; name: string },
    ticket: OpenTicket | null,
    mode: CartTable['mode'],
    { items, people }: PayPlan = { items: null, people: null },
  ) => {
    const now = saleTimeIso();
    const wanted: CartTable = {
      ticketId: ticket?.id ?? crypto.randomUUID(),
      tableId: table.id,
      tableName: ticket?.tableName ?? table.name,
      openedBy: ticket?.openedBy ?? seller.id,
      openedAt: ticket?.openedAt ?? now,
      mode,
      ...(items && { isSplit: true, items }),
    };
    const hold = { id: crypto.randomUUID(), heldAt: now };
    let current = EMPTY_CART;
    return billSwitch.run({
      name: 'open',
      // บิลหน้าร้านที่เก็บไม่สำเร็จต้องลงเครื่องก่อน ไม่งั้นหายเมื่อเปิดโต๊ะ
      prepare: async () => {
        current = await settleCart(database, true);
      },
      work: () => openTable(database, { table: wanted, current, hold }),
      isDone: async () => {
        const opened = await readCartTable(database);
        return opened?.ticketId === wanted.ticketId && opened.mode === mode;
      },
      onDone: ({ cart, table }) =>
        onSell({
          ...{ cart, table, payments: [], isNewTable: ticket === null, people },
          hadDiscount: mode === 'order' && ticket !== null && hasDiscount(ticket),
        }),
    });
  };

  /** จองกับเซิร์ฟเวอร์ก่อนคิดเงิน ไม่ได้คำตอบแล้วร้านมีเครื่องอื่น ต้องให้คนขายถามก่อน */
  const pay = async (
    table: { id: string; name: string },
    ticket: OpenTicket,
    takeOver: TicketClaim | null,
    plan: PayPlan,
  ) => {
    if (isClaiming || billSwitch.isRunningNow()) return;
    // นับเครื่องรับออเดอร์ด้วย เพราะอาจสั่งเพิ่มไปแล้ว หรือยังรับเงินได้จนปิดกะ
    const isAlone = typeof result === 'object' && !result.value.hasOtherRegisters;
    setMessage(null);
    setIsClaiming(true);
    try {
      await withClaimLock(database, async () => {
        const claiming = claimTicket(database, {
          ...{ ticketId: ticket.id, tableId: ticket.tableId, staffId: seller.id, takeOver },
        });
        const outcome = await claiming.catch(() => ({ name: 'unanswered' }) as const);
        // ไปหน้าอื่นแล้ว การจองที่ได้มาถูกเลิกเองในรอบถัดไป
        if (!isShown.current) return;
        if (outcome.name === 'claimed' || (outcome.name === 'unanswered' && isAlone)) {
          await open(table, ticket, 'pay', plan);
        } else if (outcome.name === 'unanswered') setUnchecked(plan);
      });
    } finally {
      setIsClaiming(false);
    }
  };

  const cancel = ({ ticket, operation }: CancelRequest, onCancelled: () => void) => {
    const { opId, payload } = operation;
    void billSwitch.run({
      name: payload.isWholeTicket ? 'cancel-ticket' : 'cancel-item',
      work: () => cancelOrdered(database, operation),
      isDone: () => hasTicketCancel(database, opId),
      onDone: () => {
        const label = tableLabel(ticket.tableName);
        const done = payload.isWholeTicket ? `ยกเลิก${label} แล้ว` : 'ยกเลิกรายการแล้ว';
        setMessage(
          !payload.isWholeTicket && hasDiscount(ticket) ? `${done} ${DISCOUNT_CLEARED}` : done,
        );
        onCancelled();
      },
    });
  };

  const move = ({ ticket, target, ...request }: MoveRequest, onMoved: () => void) => {
    const from = tableLabel(ticket.tableName);
    const to = tableLabel(target?.tableName ?? request.operation.payload.to.name);
    void billSwitch.run({
      name: 'move',
      work: () => moveTable(database, request),
      isDone: () => hasMovedTable(database, request),
      onDone: (ticketId) => {
        setMessage(target ? `รวม${from} เข้า${to} แล้ว` : `ย้าย${from} ไป${to} แล้ว`);
        // รอบที่ยังไม่สั่งได้รหัสบิลใหม่ จอยังไม่เห็นบิลนั้นในตอนนี้ จึงกลับไปหน้าโต๊ะ
        const isKnown = tickets?.some(({ ids }) => ticketId !== null && ids.includes(ticketId));
        const tableName = target?.tableName ?? request.operation.payload.to.name;
        setSelected(ticketId && isKnown ? { ticketId, tableName } : null);
        onMoved();
      },
    });
  };

  return (
    <div className={styles.frame}>
      {status && status.offline.level !== 'ok' && <OfflineNotice status={status} />}
      {membership && !isOffline && (
        <MembershipNotice membership={membership} role={seller.role} onRenew={onRenew} />
      )}
      <TablesBoard
        read={hasFailed ? 'failed' : result}
        onRetry={() => {
          setHasFailed(false);
          retry();
        }}
        canOpenNew={!isBlocked}
        isOrderOnly={props.isOrderOnly}
        syncPill={<SyncPill database={database} />}
        isBusy={billSwitch.isRunning || isClaiming}
        isClaiming={isClaiming}
        unchecked={unchecked}
        startsWithSplit={props.splitting !== null}
        vatRateBp={vatRateBp}
        sellerId={seller.id}
        message={message}
        ticketId={selected?.ticketId ?? null}
        onSelect={(ticket) => {
          setMessage(null);
          setUnchecked(null);
          setSelected(ticket && { ticketId: ticket.id, tableName: ticket.tableName });
        }}
        onOrder={(table, ticket) => void open(table, ticket, 'order')}
        onPay={(...request) => void pay(...request)}
        onPayUnchecked={(table, ticket, plan) => void open(table, ticket, 'pay', plan)}
        onLeaveUnchecked={() => setUnchecked(null)}
        onCancel={cancel}
        onMove={move}
        onForgetMove={(id) =>
          void billSwitch.run({
            name: 'forget-move',
            work: () => forgetLostMove(database, id),
            // ลบซ้ำได้ผลเดิม
            isDone: async () => false,
            onDone: () => {},
          })
        }
        onCounter={() => void sellAtCounter()}
      />
      {billSwitch.failure && (
        <SwitchFailedDialog
          failure={billSwitch.failure}
          isBusy={billSwitch.isRunning}
          onClose={billSwitch.closeFailure}
        />
      )}
    </div>
  );
}
