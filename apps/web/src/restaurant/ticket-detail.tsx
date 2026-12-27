import {
  MAX_BILL_LINES,
  type ServiceChargeRule,
  serviceChargeLabel,
  tableLabel,
  tableServiceCharge,
} from '@pos/core';
import { type ReactNode, useState } from 'react';
import {
  Button,
  formatBaht,
  Icon,
  IconButton,
  ignoreRepeatTap,
  Notice,
  Snackbar,
  usePhone,
} from '../platform/index.ts';
import {
  mergeOrdered,
  type OpenTicket,
  orderedTotal,
  type ShownItem,
  saleTimeIso,
  timeText,
} from '../sync/index.ts';
import { CancelDialog, type CancelRequest } from './cancel-dialog.tsx';
import { OrderBar } from './order-bar.tsx';
import { amountText, optionsText } from './table-text.ts';
import styles from './tables.module.css';

type TicketDetailProps = {
  ticket: OpenTicket;
  staffNames: Record<string, string>;
  /** ร้านมีเครื่องเดียวไม่ต้องบอกว่าสั่งจากจุดไหนหรือรอส่งให้ใครเห็น */
  hasOtherRegisters: boolean;
  /** จุดที่คิดเงินได้ เมื่อเครื่องนี้รับออเดอร์อย่างเดียว `null` คือคิดเงินที่เครื่องนี้ได้ */
  payAt: readonly string[] | null;
  syncPill: ReactNode;
  serviceCharge: ServiceChargeRule;
  sellerId: string;
  isBusy: boolean;
  /** กำลังจองคิดเงินกับเซิร์ฟเวอร์ */
  isClaiming: boolean;
  /** สิ่งที่เพิ่งทำ มือถือไม่เห็นหน้าโต๊ะที่บอกอยู่ */
  message: string | null;
  onBack: () => void;
  onMove: () => void;
  onOrder: () => void;
  onPay: () => void;
  onSplit: () => void;
  onCancel: (request: CancelRequest, onCancelled: () => void) => void;
};

/** แถวเรียงตามรอบอยู่แล้ว */
function roundsOf(items: readonly ShownItem[]): ShownItem[][] {
  const rounds: ShownItem[][] = [];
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
  const { ticket, staffNames, hasOtherRegisters, payAt, sellerId, isBusy, isClaiming } = props;
  const { message, onBack, onMove, onOrder, onPay, onSplit, onCancel } = props;
  /** `null` ข้างในคือทั้งโต๊ะ */
  const [cancelling, setCancelling] = useState<{ item: ShownItem | null } | null>(null);
  const now = saleTimeIso();
  const lines = mergeOrdered(ticket.items);
  const total = orderedTotal(lines);
  const { serviceChargeBp } = tableServiceCharge(props.serviceCharge, lines);
  const isTooLong = lines.length > MAX_BILL_LINES;
  const opener = staffNames[ticket.openedBy];
  const title = tableLabel(ticket.tableName);
  const hasDraft = ticket.draft.length > 0;
  /** เครื่องที่ถือเดินรับออเดอร์ ปุ่มที่ใช้ทุกรอบอยู่ล่างจอ ปุ่มที่ใช้น้อยอยู่บน */
  const isOneHand = usePhone() && payAt !== null;
  const opened = `เปิด ${timeText(ticket.openedAt, now)}${opener ? ` โดย ${opener}` : ''}`;
  const orderButton = (
    <Button
      variant={hasDraft || payAt ? 'next' : 'secondary'}
      disabled={isBusy}
      onClick={({ nativeEvent }) => {
        ignoreRepeatTap(nativeEvent);
        onOrder();
      }}
    >
      {hasDraft ? 'สั่งต่อ' : 'สั่งเพิ่ม'}
    </Button>
  );
  // เซิร์ฟเวอร์ไม่ย้ายโต๊ะที่กำลังคิดเงิน
  const moveButton = !ticket.claim && (
    <Button
      disabled={isBusy}
      onClick={({ nativeEvent }) => {
        // โต๊ะให้เลือกขึ้นมาแทนที่ปุ่มนี้
        ignoreRepeatTap(nativeEvent);
        onMove();
      }}
    >
      ย้ายโต๊ะ
    </Button>
  );
  const cancelButton = lines.length > 0 && (
    <Button variant="danger" disabled={isBusy} onClick={() => setCancelling({ item: null })}>
      ยกเลิกทั้งโต๊ะ
    </Button>
  );

  return (
    <section
      className={styles.detailPane}
      aria-label={title}
      data-one-hand={isOneHand ? '' : undefined}
    >
      {isOneHand ? (
        <>
          <OrderBar title={title} detail={opened} syncPill={props.syncPill} />
          <div className={styles.actions}>
            {moveButton}
            {cancelButton}
          </div>
        </>
      ) : (
        <>
          <div className={styles.phoneOnly}>
            <Button size="small" disabled={isBusy} onClick={onBack}>
              <Icon name="back" size={20} />
              ทุกโต๊ะ
            </Button>
          </div>
          <header>
            <h1>{title}</h1>
            <p className={styles.detail}>{opened}</p>
          </header>
        </>
      )}
      <div className={styles.phoneOnly}>
        <Snackbar message={message} />
      </div>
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
                  {hasOtherRegisters && first.registerName && ` ที่ ${first.registerName}`}
                </span>
                {first.tableName && first.tableName !== ticket.tableName && (
                  <span className={styles.tag}>จาก{tableLabel(first.tableName)}</span>
                )}
                {hasOtherRegisters && first.isUnsent && <span className={styles.tag}>รอส่ง</span>}
              </h2>
              <ul className={styles.orderedItems}>
                {round.map((item) => {
                  const { line, cancelledMilli, settledMilli, remainingMilli } = item;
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
                        {settledMilli > 0 && <span>คิดเงินแล้ว {amountText(line, settledMilli)}</span>}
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
        {ticket.claim && (
          <Notice>
            ข้อมูลล่าสุดคือ {ticket.claim.registerName} กำลังคิดเงินโต๊ะนี้ ถามก่อนสั่งเพิ่มหรือยกเลิก และยังย้ายโต๊ะไม่ได้
          </Notice>
        )}
        {hasDraft && <Notice>รอบนี้ยังไม่ได้สั่ง กดสั่งต่อเพื่อสั่งหรือลบออก แล้วจึงคิดเงินได้</Notice>}
        {!payAt && isTooLong && (
          <Notice tone="error">
            โต๊ะนี้มีรายการเกิน {MAX_BILL_LINES} แบบ กด "แยกบิล" เพื่อคิดเงินทีละส่วน
          </Notice>
        )}
        {payAt && (
          <p className={styles.item}>
            <span>ยอดตอนนี้{isOneHand && payAt.length > 0 && ` คิดเงินที่ ${payAt.join(' หรือ ')}`}</span>
            <strong>{totalText(total)}</strong>
          </p>
        )}
        {payAt && !isOneHand && (
          <Notice>
            เครื่องนี้รับออเดอร์อย่างเดียว {payAt.length > 0 && `คิดเงินที่ ${payAt.join(' หรือ ')}`}
          </Notice>
        )}
        {serviceChargeBp > 0 && (
          <p className={styles.detail}>ยอดยังไม่รวม{serviceChargeLabel(serviceChargeBp)}</p>
        )}
        {!isOneHand && (
          <div className={styles.actions}>
            {!payAt && orderButton}
            {moveButton}
            {!payAt && !hasDraft && lines.length > 0 && (
              <Button
                disabled={isBusy}
                onClick={({ nativeEvent }) => {
                  // รายการให้เลือกขึ้นมาแทนที่ปุ่มนี้
                  ignoreRepeatTap(nativeEvent);
                  onSplit();
                }}
              >
                แยกบิล
              </Button>
            )}
            {cancelButton}
          </div>
        )}
        {isOneHand ? (
          <div className={styles.nextRow}>
            <IconButton
              icon="back"
              label="ทุกโต๊ะ"
              disabled={isBusy}
              onClick={({ nativeEvent }) => {
                // โต๊ะขึ้นมาแทนที่ปุ่มนี้
                ignoreRepeatTap(nativeEvent);
                onBack();
              }}
            />
            {orderButton}
          </div>
        ) : (
          payAt && orderButton
        )}
        {!payAt && !hasDraft && (
          <Button
            variant="next"
            disabled={isBusy || lines.length === 0 || isTooLong}
            onClick={({ nativeEvent }) => {
              // ปุ่มรับเงินขึ้นมาแทนที่ปุ่มนี้
              ignoreRepeatTap(nativeEvent);
              onPay();
            }}
          >
            {isClaiming ? 'กำลังเช็กกับเครื่องอื่น' : `คิดเงิน ${totalText(total)}`}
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
