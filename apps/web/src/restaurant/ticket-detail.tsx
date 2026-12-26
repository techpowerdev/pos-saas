import { tableLabel } from '@pos/core';
import { useState } from 'react';
import { Button, formatBaht, Icon, ignoreRepeatTap, Notice } from '../platform/index.ts';
import {
  mergeOrdered,
  type OpenTicket,
  type OrderedItem,
  orderedTotal,
  timeText,
} from '../sync/index.ts';
import { CancelDialog, type CancelRequest } from './cancel-dialog.tsx';
import { amountText, optionsText } from './table-text.ts';
import styles from './tables.module.css';

type TicketDetailProps = {
  ticket: OpenTicket;
  staffNames: Record<string, string>;
  sellerId: string;
  isBusy: boolean;
  onBack: () => void;
  onOrder: () => void;
  onPay: () => void;
  onCancel: (request: CancelRequest, onCancelled: () => void) => void;
};

/** แถวเรียงตามรอบอยู่แล้ว */
function roundsOf(items: readonly OrderedItem[]): OrderedItem[][] {
  const rounds: OrderedItem[][] = [];
  for (const item of items) {
    const last = rounds.at(-1);
    if (last?.[0]?.roundId === item.roundId) last.push(item);
    else rounds.push([item]);
  }
  return rounds;
}

const totalText = (satang: number | null) => (satang === null ? '–' : formatBaht(satang));

/** รายการของโต๊ะแยกตามรอบ */
export function TicketDetail(props: TicketDetailProps) {
  const { ticket, staffNames, sellerId, isBusy, onBack, onOrder, onPay, onCancel } = props;
  /** `null` ข้างในคือทั้งโต๊ะ */
  const [cancelling, setCancelling] = useState<{ item: OrderedItem | null } | null>(null);
  const now = new Date().toISOString();
  const lines = mergeOrdered(ticket.items);
  const total = orderedTotal(lines);
  const opener = staffNames[ticket.openedBy];
  const title = tableLabel(ticket.tableName);
  const hasDraft = ticket.draft.length > 0;

  return (
    <section className={styles.detailPane} aria-label={title}>
      <div className={styles.phoneOnly}>
        <Button size="small" onClick={onBack}>
          <Icon name="back" size={20} />
          ทุกโต๊ะ
        </Button>
      </div>
      <header>
        <h1>{title}</h1>
        <p className={styles.detail}>
          เปิด {timeText(ticket.openedAt, now)}
          {opener && ` โดย ${opener}`}
        </p>
      </header>
      <div className={styles.rounds}>
        {roundsOf(ticket.items).map((round, index) => {
          const [first] = round;
          if (!first) return null;
          const name = staffNames[first.orderedBy];
          return (
            <section key={first.roundId} aria-label={`รอบที่ ${index + 1}`}>
              <h2 className={styles.roundHead}>
                รอบที่ {index + 1}
                <span>
                  {timeText(first.orderedAt, now)}
                  {name && ` ${name}`}
                </span>
              </h2>
              <ul className={styles.orderedItems}>
                {round.map((item) => {
                  const { line, remainingMilli } = item;
                  const cancelledMilli = line.qtyMilli - remainingMilli;
                  const isGone = remainingMilli <= 0;
                  return (
                    <li key={item.id} data-gone={isGone ? '' : undefined}>
                      <span className={styles.name}>
                        <strong>
                          {amountText(line, isGone ? line.qtyMilli : remainingMilli)} {line.name}
                        </strong>
                        {optionsText(line) && <span>{optionsText(line)}</span>}
                        {cancelledMilli > 0 && (
                          <span>
                            {isGone ? 'ยกเลิกแล้ว' : `ยกเลิกแล้ว ${amountText(line, cancelledMilli)}`}
                          </span>
                        )}
                      </span>
                      {!isGone && (
                        <>
                          <span>
                            {totalText(orderedTotal([{ ...line, qtyMilli: remainingMilli }]))}
                          </span>
                          <Button
                            size="small"
                            disabled={isBusy}
                            aria-label={`ยกเลิก ${line.name} รอบที่ ${index + 1}`}
                            onClick={() => setCancelling({ item })}
                          >
                            ยกเลิก
                          </Button>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
        {hasDraft && (
          <section aria-label="ยังไม่สั่ง">
            <h2 className={styles.roundHead}>ยังไม่สั่ง</h2>
            <ul className={styles.orderedItems}>
              {ticket.draft.map((line) => (
                <li key={line.id}>
                  <span className={styles.name}>
                    <strong>
                      {amountText(line, line.qtyMilli)} {line.name}
                    </strong>
                    {optionsText(line) && <span>{optionsText(line)}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <footer className={styles.detailFoot}>
        {hasDraft && <Notice>รอบนี้ยังไม่ได้สั่ง กดสั่งต่อเพื่อสั่งหรือลบออก แล้วจึงคิดเงินได้</Notice>}
        <div className={styles.actions}>
          <Button
            variant={hasDraft ? 'next' : 'secondary'}
            disabled={isBusy}
            onClick={({ nativeEvent }) => {
              ignoreRepeatTap(nativeEvent);
              onOrder();
            }}
          >
            {hasDraft ? 'สั่งต่อ' : 'สั่งเพิ่ม'}
          </Button>
          {lines.length > 0 && (
            <Button
              variant="danger"
              disabled={isBusy}
              onClick={() => setCancelling({ item: null })}
            >
              ยกเลิกทั้งโต๊ะ
            </Button>
          )}
        </div>
        {!hasDraft && (
          <Button
            variant="next"
            disabled={isBusy || lines.length === 0}
            onClick={({ nativeEvent }) => {
              // ปุ่มรับเงินขึ้นมาแทนที่ปุ่มนี้
              ignoreRepeatTap(nativeEvent);
              onPay();
            }}
          >
            คิดเงิน {totalText(total)}
          </Button>
        )}
      </footer>
      {cancelling && (
        <CancelDialog
          ticket={ticket}
          item={cancelling.item}
          sellerId={sellerId}
          isBusy={isBusy}
          onConfirm={(request) => onCancel(request, () => setCancelling(null))}
          onClose={() => {
            if (!isBusy) setCancelling(null);
          }}
        />
      )}
    </section>
  );
}
