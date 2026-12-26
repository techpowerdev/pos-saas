import { tableLabel } from '@pos/core';
import { useCallback, useState } from 'react';
import { type CancelRequest, TablesBoard } from '../restaurant/index.ts';
import {
  type Cart,
  type CartPayment,
  type CartTable,
  cancelItem,
  cancelTicket,
  EMPTY_CART,
  hasTicketCancel,
  type OpenTicket,
  openTable,
  readCartTable,
  readPayments,
  readTables,
  useLiveRead,
  useMembership,
  useSyncStatus,
} from '../sync/index.ts';
import { SwitchFailedDialog } from './held-bills.tsx';
import { MembershipNotice } from './membership-limit.tsx';
import { OfflineNotice } from './offline-limit.tsx';
import styles from './sale.module.css';
import { SalePage, type SalePageProps } from './sale-page.tsx';
import { useBillSwitch } from './use-bill-switch.ts';
import { loadCart, settleCart } from './use-saved-cart.ts';

type SaleFloorProps = Omit<SalePageProps, 'table' | 'isNewTable' | 'onTables'> & {
  savedTable: CartTable | null;
  hasTables: boolean;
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
};
type Place = Selling | { name: 'tables'; message: string | null };

const DISCOUNT_CLEARED = 'ส่วนลดที่ใส่ไว้ถูกล้าง ให้ใส่ใหม่ตอนคิดเงิน';

const hasDiscount = ({ bill }: Pick<OpenTicket, 'bill'>) =>
  bill !== null && (bill.discount !== null || bill.lines.some(({ discount }) => discount));

/** เลือกว่าจะเห็นหน้าโต๊ะหรือหน้าขาย ร้านที่ไม่ใช้โต๊ะได้หน้าขายเสมอ */
export function SaleFloor(props: SaleFloorProps) {
  const { savedTable, hasTables, savedCart, savedPayments, ...sale } = props;
  const [place, setPlace] = useState<Place>(() =>
    // บิลหน้าร้านที่ทำค้างต้องเห็นก่อน
    hasTables && !savedTable && savedCart.lines.length === 0
      ? { name: 'tables', message: null }
      : {
          ...{ name: 'sale', visit: 0, cart: savedCart, payments: savedPayments },
          ...{ table: savedTable, isNewTable: false, hadDiscount: false },
        },
  );

  if (place.name === 'tables') {
    return (
      <Tables
        {...sale}
        message={place.message}
        onSell={(next) => setPlace({ name: 'sale', visit: Date.now(), ...next })}
      />
    );
  }
  const { visit, cart, payments, table, isNewTable, hadDiscount } = place;
  return (
    <SalePage
      key={visit}
      {...sale}
      savedCart={cart}
      savedPayments={payments}
      table={table}
      isNewTable={isNewTable}
      onTables={
        hasTables || table
          ? (message) =>
              setPlace({
                name: 'tables',
                message: message && hadDiscount ? `${message} ${DISCOUNT_CLEARED}` : message,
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
  onSell: (next: Omit<Selling, 'name' | 'visit'>) => void;
};

function Tables(props: TablesProps) {
  const { database, seller, onRenew, onTabReplaced, onSell } = props;
  const read = useCallback(() => readTables(database), [database]);
  const { result, retry } = useLiveRead(read);
  const [message, setMessage] = useState(props.message);
  const [ticketId, setTicketId] = useState<string | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  const billSwitch = useBillSwitch(database, onTabReplaced);
  const status = useSyncStatus(database);
  const membership = useMembership(database);
  const isOffline = status?.offline.level === 'blocked';
  const isBlocked = isOffline || membership?.status === 'blocked';

  const sellAtCounter = useCallback(async () => {
    try {
      const cart = await loadCart(database);
      const payments = await readPayments(database);
      onSell({ cart, payments, table: null, isNewTable: false, hadDiscount: false });
    } catch {
      setHasFailed(true);
    }
  }, [database, onSell]);

  const open = (
    table: { id: string; name: string },
    ticket: OpenTicket | null,
    mode: CartTable['mode'],
  ) => {
    const now = new Date().toISOString();
    const wanted: CartTable = {
      ticketId: ticket?.id ?? crypto.randomUUID(),
      tableId: table.id,
      tableName: ticket?.tableName ?? table.name,
      openedBy: ticket?.openedBy ?? seller.id,
      openedAt: ticket?.openedAt ?? now,
      mode,
    };
    const hold = { id: crypto.randomUUID(), heldAt: now };
    let current = EMPTY_CART;
    void billSwitch.run({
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
          ...{ cart, table, payments: [], isNewTable: ticket === null },
          hadDiscount: mode === 'order' && ticket !== null && hasDiscount(ticket),
        }),
    });
  };

  const cancel = ({ ticket, operation, item }: CancelRequest, onCancelled: () => void) => {
    const { opId } = operation;
    void billSwitch.run({
      name: item ? 'cancel-item' : 'cancel-ticket',
      work: () =>
        item
          ? cancelItem(database, item, operation)
          : cancelTicket(database, ticket.id, operation.payload, operation),
      isDone: () => hasTicketCancel(database, opId),
      onDone: () => {
        const done = item ? 'ยกเลิกรายการแล้ว' : `ยกเลิก${tableLabel(ticket.tableName)} แล้ว`;
        setMessage(item && hasDiscount(ticket) ? `${done} ${DISCOUNT_CLEARED}` : done);
        onCancelled();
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
        isBusy={billSwitch.isRunning}
        sellerId={seller.id}
        message={message}
        ticketId={ticketId}
        onSelect={(id) => {
          setMessage(null);
          setTicketId(id);
        }}
        onOrder={(table, ticket) => open(table, ticket, 'order')}
        onPay={(table, ticket) => open(table, ticket, 'pay')}
        onCancel={cancel}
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
