import { tableLabel } from '@pos/core';
import { useEffect, useMemo, useState } from 'react';
import { Button, formatBaht, ignoreRepeatTap, Notice, Snackbar } from '../platform/index.ts';
import {
  type LiveRead,
  mergeOrdered,
  type OpenTables,
  type OpenTicket,
  orderedTotal,
} from '../sync/index.ts';
import type { CancelRequest } from './cancel-dialog.tsx';
import { STATUS_NAMES, sittingText, statusOf } from './table-text.ts';
import styles from './tables.module.css';
import { TicketDetail } from './ticket-detail.tsx';

type Table = { id: string; name: string };
type Card = { key: string; table: Table; ticket: OpenTicket | null };
type Zone = { name: string | null; cards: Card[] };

const LEFTOVER_ZONE = 'โต๊ะที่ยังไม่คิดเงิน';

/** โต๊ะที่เลิกใช้ หรือเจ้าของปิดสวิตช์แล้ว ต้องยังเห็นอยู่จนคิดเงิน */
function zonesOf({ tables, tickets }: OpenTables): Zone[] {
  const zones = new Map<string | null, Zone>();
  const add = (name: string | null, card: Card) => {
    const zone = zones.get(name);
    if (zone) zone.cards.push(card);
    else zones.set(name, { name, cards: [card] });
  };
  const known = new Set<string>();
  for (const { id, name, zone } of tables) {
    known.add(id);
    const own = tickets.filter(({ tableId }) => tableId === id);
    const table = { id, name };
    if (own.length === 0) add(zone, { key: id, table, ticket: null });
    for (const ticket of own) add(zone, { key: ticket.id, table, ticket });
  }
  for (const ticket of tickets) {
    if (known.has(ticket.tableId)) continue;
    const table = { id: ticket.tableId, name: ticket.tableName };
    add(LEFTOVER_ZONE, { key: ticket.id, table, ticket });
  }
  return [...zones.values()];
}

const MINUTE_MS = 60_000;

function useMinutes(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE_MS / 2);
    return () => clearInterval(timer);
  }, []);
  return now;
}

type TablesBoardProps = {
  read: LiveRead<OpenTables>;
  onRetry: () => void;
  /** ครบกำหนดต่อเน็ตหรือค่าสมาชิกหมด โต๊ะที่เปิดอยู่ยังสั่งเพิ่มและคิดเงินได้ */
  canOpenNew: boolean;
  isBusy: boolean;
  sellerId: string;
  message: string | null;
  /** โต๊ะที่เปิดดูรายละเอียดอยู่ */
  ticketId: string | null;
  onSelect: (ticketId: string | null) => void;
  onOrder: (table: Table, ticket: OpenTicket | null) => void;
  onPay: (table: Table, ticket: OpenTicket) => void;
  onCancel: (request: CancelRequest, onCancelled: () => void) => void;
  onCounter: () => void;
};

/** ทุกโต๊ะในเครื่องนี้ แตะโต๊ะว่างเพื่อสั่ง แตะโต๊ะที่มีลูกค้าเพื่อดูรายการ */
export function TablesBoard(props: TablesBoardProps) {
  const { read, canOpenNew, isBusy, message, ticketId, onSelect, onOrder, onCounter } = props;
  const now = useMinutes();
  const value = typeof read === 'object' ? read.value : null;
  const zones = useMemo(() => (value ? zonesOf(value) : []), [value]);
  const totals = useMemo(
    () => new Map(value?.tickets.map(({ id, items }) => [id, orderedTotal(mergeOrdered(items))])),
    [value],
  );
  const selected = value?.tickets.find(({ id }) => id === ticketId) ?? null;
  const counter = (
    <Button
      disabled={isBusy}
      onClick={({ nativeEvent }) => {
        ignoreRepeatTap(nativeEvent);
        onCounter();
      }}
    >
      ขายหน้าร้าน
    </Button>
  );

  if (!value) {
    return (
      <div className={styles.boardMessage}>
        {read === 'loading' ? (
          <p role="status">กำลังเปิดหน้าโต๊ะ</p>
        ) : (
          <>
            <Notice tone="error">
              อ่านข้อมูลโต๊ะในเครื่องไม่ได้ อย่าลบแอปหรือล้างข้อมูล รายการที่สั่งแล้วยังอยู่ในเครื่อง ลองใหม่อีกครั้ง
            </Notice>
            <Button onClick={props.onRetry}>ลองใหม่</Button>
          </>
        )}
      </div>
    );
  }

  const select = selected && {
    table: { id: selected.tableId, name: selected.tableName },
    ticket: selected,
  };
  return (
    <div className={styles.floor} data-view={selected ? 'detail' : 'board'}>
      <section className={styles.board} aria-label="โต๊ะ">
        <div className={styles.item}>
          <h1>โต๊ะ</h1>
          {counter}
        </div>
        <Snackbar message={message} />
        {!canOpenNew && (
          <Notice tone="error">ยังเปิดโต๊ะใหม่ไม่ได้ โต๊ะที่เปิดอยู่สั่งเพิ่มและคิดเงินได้ตามปกติ</Notice>
        )}
        {value.hasOtherRegisters && (
          <Notice>เห็นเฉพาะโต๊ะที่เปิดจากเครื่องนี้ ใช้เครื่องเดียวต่อโต๊ะจนกว่าจะคิดเงิน</Notice>
        )}
        {zones.length === 0 && (
          <p className={styles.empty}>ยังไม่มีโต๊ะ ให้เจ้าของเพิ่มที่แท็บ "ร้าน" แล้วต่อเน็ตเพื่อรับรายการโต๊ะ</p>
        )}
        {zones.map(({ name, cards }) => (
          <section key={name ?? ''} aria-label={name ?? 'ไม่แบ่งโซน'}>
            {name && <h2 className={styles.zone}>{name}</h2>}
            <ul className={styles.cards}>
              {cards.map(({ key, table, ticket }) => {
                const status = statusOf(ticket);
                const total = ticket && totals.get(ticket.id);
                return (
                  <li key={key}>
                    <button
                      type="button"
                      className={styles.tableCard}
                      data-status={status}
                      aria-current={ticket?.id === ticketId ? 'true' : undefined}
                      aria-disabled={isBusy || (!ticket && !canOpenNew) ? true : undefined}
                      onClick={({ nativeEvent }) => {
                        if (isBusy || (!ticket && !canOpenNew)) return;
                        ignoreRepeatTap(nativeEvent);
                        if (ticket) onSelect(ticket.id);
                        else onOrder(table, null);
                      }}
                    >
                      <strong>{tableLabel(ticket?.tableName ?? table.name)}</strong>
                      <span className={styles.status}>{STATUS_NAMES[status]}</span>
                      {ticket && (
                        <>
                          {/* รอบแรกยังไม่สั่งจึงยังไม่มียอด */}
                          {total !== 0 && (
                            <span className={styles.cardTotal}>
                              {typeof total === 'number' ? formatBaht(total) : '–'}
                            </span>
                          )}
                          <span className={styles.detail}>{sittingText(ticket.openedAt, now)}</span>
                        </>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </section>
      {select && (
        <TicketDetail
          key={select.ticket.id}
          ticket={select.ticket}
          staffNames={value.staffNames}
          sellerId={props.sellerId}
          isBusy={isBusy}
          onBack={() => onSelect(null)}
          onOrder={() => onOrder(select.table, select.ticket)}
          onPay={() => props.onPay(select.table, select.ticket)}
          onCancel={props.onCancel}
        />
      )}
    </div>
  );
}
