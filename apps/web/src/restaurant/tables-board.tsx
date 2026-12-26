import { type TicketClaim, tableLabel } from '@pos/core';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Button, formatBaht, Icon, ignoreRepeatTap, Notice, Snackbar } from '../platform/index.ts';
import {
  type LiveRead,
  mergeOrdered,
  type OpenTables,
  type OpenTicket,
  orderedTotal,
  timeText,
  useTicketFreshness,
} from '../sync/index.ts';
import type { CancelRequest } from './cancel-dialog.tsx';
import { MoveConfirm, type MoveRequest } from './move-confirm.tsx';
import { STATUS_NAMES, sittingText, statusOf } from './table-text.ts';
import styles from './tables.module.css';
import { ClaimedTicket, UncheckedPayment } from './ticket-claimed.tsx';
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
  /** ไม่มีปุ่มคิดเงินและขายหน้าร้าน */
  isOrderOnly: boolean;
  isBusy: boolean;
  /** กำลังจองคิดเงินกับเซิร์ฟเวอร์ */
  isClaiming: boolean;
  /** จองไม่ได้เพราะไม่ได้คำตอบ ต้องให้คนขายยืนยันก่อนคิดเงิน */
  isUnchecked: boolean;
  sellerId: string;
  message: string | null;
  /** โต๊ะที่เปิดดูรายละเอียดอยู่ */
  ticketId: string | null;
  onSelect: (ticket: OpenTicket | null) => void;
  onOrder: (table: Table, ticket: OpenTicket | null) => void;
  /** `takeOver` คือการจองของเครื่องอื่นที่คนขายเห็นแล้วขอคิดเงินแทน */
  onPay: (table: Table, ticket: OpenTicket, takeOver: TicketClaim | null) => void;
  /** คิดเงินจากข้อมูลในเครื่องหลังถามเครื่องอื่นแล้ว */
  onPayUnchecked: (table: Table, ticket: OpenTicket) => void;
  onLeaveUnchecked: () => void;
  onCancel: (request: CancelRequest, onCancelled: () => void) => void;
  onMove: (request: MoveRequest, onMoved: () => void) => void;
  /** รับทราบว่าการย้ายไม่มีผล */
  onForgetMove: (id: string) => void;
  onCounter: () => void;
};

/** โต๊ะที่กำลังย้าย `to` คือปลายทางที่แตะแล้ว พร้อมบิลที่คนขายเห็นตอนแตะ */
type Moving = {
  ticketId: string;
  fromId: string;
  to: { table: Table; targetId: string | null } | null;
};

type MoveHeadingProps = {
  ticket: OpenTicket;
  total: number | null;
  isBusy: boolean;
  onBack: () => void;
};

/** หน้าโต๊ะเปลี่ยนเป็นหน้าเลือกปลายทาง โปรแกรมอ่านจอจึงต้องย้ายมาที่หัวข้อ */
function MoveHeading({ ticket, total, isBusy, onBack }: MoveHeadingProps) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  const label = tableLabel(ticket.tableName);
  return (
    <>
      <div>
        <Button
          size="small"
          disabled={isBusy}
          onClick={({ nativeEvent }) => {
            // หน้าโต๊ะขึ้นมาแทนที่ปุ่มนี้
            ignoreRepeatTap(nativeEvent);
            onBack();
          }}
        >
          <Icon name="back" size={20} />
          ไม่ย้าย
        </Button>
      </div>
      <header>
        <h1 ref={title} tabIndex={-1}>
          ย้าย{label} ไปไหน
        </h1>
        <p className={styles.detail}>
          ยอด {total === null ? '–' : formatBaht(total)} รายการตามไปทั้งหมด
        </p>
      </header>
    </>
  );
}

/** ทุกโต๊ะที่ทุกเครื่องในร้านใช้ร่วมกัน แตะโต๊ะว่างเพื่อสั่ง แตะโต๊ะที่มีลูกค้าเพื่อดูรายการ */
export function TablesBoard(props: TablesBoardProps) {
  const { read, canOpenNew, isOrderOnly, isBusy, message, ticketId } = props;
  const { onSelect, onOrder, onCounter } = props;
  const now = useMinutes();
  const { isStale, answeredAt } = useTicketFreshness();
  const value = typeof read === 'object' ? read.value : null;
  const zones = useMemo(() => (value ? zonesOf(value) : []), [value]);
  const totals = useMemo(
    () => new Map(value?.tickets.map(({ id, items }) => [id, orderedTotal(mergeOrdered(items))])),
    [value],
  );
  const selected = value?.tickets.find(({ ids }) => ticketId && ids.includes(ticketId)) ?? null;
  const [wanted, setMoving] = useState<Moving | null>(null);
  const isMoving =
    selected !== null &&
    (!selected.claim || isStale) &&
    wanted !== null &&
    // ย้ายเสร็จแล้ว หรือเครื่องอื่นย้ายไปก่อน
    selected.id === wanted.ticketId &&
    selected.tableId === wanted.fromId;
  const to = isMoving ? wanted.to : null;
  const target =
    (to &&
      value?.tickets.find(({ tableId, id }) => tableId === to.table.id && id !== selected?.id)) ??
    null;
  // เครื่องอื่นเปิด ปิด หรือเริ่มคิดเงินโต๊ะนั้นหลังแตะ ต้องเลือกใหม่จากสิ่งที่เห็นตอนนี้
  const isChanged = to !== null && ((target?.id ?? null) !== to.targetId || target?.claim != null);
  const isPicking = isMoving && (to === null || isChanged);
  const choose = (to: Moving['to']) => {
    if (selected) setMoving({ ticketId: selected.id, fromId: selected.tableId, to });
  };
  const counter = !isOrderOnly && (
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

  let detail: ReactNode = null;
  if (selected) {
    const table = { id: selected.tableId, name: selected.tableName };
    const { claim } = selected;
    const total = totals.get(selected.id);
    const step = {
      tableName: selected.tableName,
      total: typeof total === 'number' ? formatBaht(total) : '–',
      isBusy,
    };
    const onBack = () => onSelect(null);
    if (isPicking) detail = null;
    else if (to) {
      detail = (
        <MoveConfirm
          ticket={selected}
          to={to.table}
          target={target}
          sellerId={props.sellerId}
          isBusy={isBusy}
          onBack={() => choose(null)}
          onConfirm={(request) => props.onMove(request, () => setMoving(null))}
        />
      );
    } else if (props.isUnchecked) {
      detail = (
        <UncheckedPayment
          {...step}
          isOffline={isStale}
          answeredAt={answeredAt}
          claim={claim}
          onBack={props.onLeaveUnchecked}
          onConfirm={() => props.onPayUnchecked(table, selected)}
        />
      );
    } else if (claim && !isStale) {
      detail = (
        <ClaimedTicket
          {...step}
          claim={claim}
          now={now}
          onBack={onBack}
          onTakeOver={isOrderOnly ? null : () => props.onPay(table, selected, claim)}
        />
      );
    } else {
      detail = (
        <TicketDetail
          key={selected.id}
          ticket={selected}
          staffNames={value.staffNames}
          hasOtherRegisters={value.hasOtherRegisters}
          payAt={isOrderOnly ? value.payAt : null}
          sellerId={props.sellerId}
          isBusy={isBusy}
          isClaiming={props.isClaiming}
          message={message}
          onBack={onBack}
          onMove={() => choose(null)}
          onOrder={() => onOrder(table, selected)}
          onPay={() => props.onPay(table, selected, claim)}
          onCancel={props.onCancel}
        />
      );
    }
  }
  return (
    <div className={styles.floor} data-view={detail ? 'detail' : 'board'}>
      <section
        className={styles.board}
        aria-label={isMoving && selected ? `ย้าย${tableLabel(selected.tableName)} ไปไหน` : 'โต๊ะ'}
      >
        {isMoving && selected ? (
          <MoveHeading
            ticket={selected}
            total={totals.get(selected.id) ?? null}
            isBusy={isBusy}
            onBack={() => setMoving(null)}
          />
        ) : (
          <>
            <div className={styles.item}>
              <h1>โต๊ะ</h1>
              {counter}
            </div>
            <Snackbar message={message} />
            {value.lostMoves.map(({ id, from, to, now }) => (
              <div key={id} className={styles.item}>
                <Notice tone="error">
                  {tableLabel(from)} ไม่ได้ไป{tableLabel(to)} เพราะเครื่องอื่นย้ายหรือคิดเงินก่อน ตอนนี้อยู่ที่
                  {tableLabel(now)}
                </Notice>
                <Button size="small" disabled={isBusy} onClick={() => props.onForgetMove(id)}>
                  รับทราบ
                </Button>
              </div>
            ))}
          </>
        )}
        {isMoving && isChanged && (
          <Notice tone="error">{tableLabel(to.table.name)} เพิ่งเปลี่ยนที่เครื่องอื่น เลือกโต๊ะอีกครั้ง</Notice>
        )}
        {!canOpenNew && !isMoving && (
          <Notice tone="error">
            ยังเปิดโต๊ะใหม่ไม่ได้ โต๊ะที่เปิดอยู่{isOrderOnly ? 'สั่งเพิ่ม' : 'สั่งเพิ่มและคิดเงิน'}ได้ตามปกติ
          </Notice>
        )}
        {value.hasOtherRegisters && isStale && (
          <Notice icon="cloud">
            {answeredAt === null
              ? 'ไม่มีเน็ต ยังไม่เห็นโต๊ะของเครื่องอื่น'
              : `ไม่มีเน็ต โต๊ะของเครื่องอื่นเป็นข้อมูลเมื่อ ${timeText(new Date(answeredAt).toISOString(), new Date(now).toISOString())}`}{' '}
            ยังสั่งได้ รายการจะส่งเองเมื่อเน็ตกลับมา
          </Notice>
        )}
        {zones.length === 0 && (
          <p className={styles.empty}>ยังไม่มีโต๊ะ ให้เจ้าของเพิ่มที่แท็บ "ร้าน" แล้วต่อเน็ตเพื่อรับรายการโต๊ะ</p>
        )}
        {zones.map(({ name, cards }) => (
          <section key={name ?? ''} aria-label={name ?? 'ไม่แบ่งโซน'}>
            {name && <h2 className={styles.zone}>{name}</h2>}
            <ul className={styles.cards}>
              {cards.map(({ key, table, ticket }) => {
                if (isMoving && ticket === selected) return null;
                const isClosed = isMoving ? ticket?.claim != null : !ticket && !canOpenNew;
                const status = statusOf(ticket);
                const total = ticket && totals.get(ticket.id);
                return (
                  <li key={key}>
                    <button
                      type="button"
                      className={styles.tableCard}
                      data-status={status}
                      aria-current={
                        (isMoving ? to?.table.id === table.id : ticket && ticket === selected)
                          ? 'true'
                          : undefined
                      }
                      aria-disabled={isBusy || isClosed ? true : undefined}
                      onClick={({ nativeEvent }) => {
                        if (isBusy || isClosed) return;
                        ignoreRepeatTap(nativeEvent);
                        if (isMoving) {
                          const targetId = ticket?.id ?? null;
                          choose({ table, targetId });
                        } else if (ticket) onSelect(ticket);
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
                          <span className={styles.detail}>
                            {ticket.claim
                              ? `ที่ ${ticket.claim.registerName}`
                              : sittingText(ticket.openedAt, now)}
                          </span>
                        </>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {isMoving && <Notice>เลือกโต๊ะที่มีลูกค้าอยู่ คือรวมเป็นบิลเดียวกัน</Notice>}
      </section>
      {detail}
    </div>
  );
}
