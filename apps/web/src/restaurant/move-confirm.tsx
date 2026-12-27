import { tableLabel } from '@pos/core';
import { Button, Card, formatBaht, ignoreRepeatTap, Notice } from '../platform/index.ts';
import {
  mergeOrdered,
  newTicketMove,
  type OpenTicket,
  orderedTotal,
  saleTimeIso,
  type TableMove,
} from '../sync/index.ts';
import styles from './tables.module.css';
import { TicketStep } from './ticket-step.tsx';

/** `target` คือบิลที่ปลายทาง `null` คือโต๊ะว่าง */
export type MoveRequest = TableMove & { ticket: OpenTicket; target: OpenTicket | null };

type MoveConfirmProps = {
  ticket: OpenTicket;
  to: { id: string; name: string };
  target: OpenTicket | null;
  sellerId: string;
  isBusy: boolean;
  /** กลับไปเลือกโต๊ะ */
  onBack: () => void;
  onConfirm: (request: MoveRequest) => void;
};

const totalOf = ({ items }: OpenTicket) => orderedTotal(mergeOrdered(items));
const totalText = (satang: number | null) => (satang === null ? '–' : formatBaht(satang));
const hasUnpaid = ({ items }: OpenTicket) => items.some(({ remainingMilli }) => remainingMilli > 0);

/** ยืนยันครั้งเดียวก่อนย้าย ถ้าโต๊ะนั้นมีลูกค้าต้องเห็นยอดรวมก่อน เพราะแยกโต๊ะกลับไม่ได้ */
export function MoveConfirm(props: MoveConfirmProps) {
  const { ticket, to, target, sellerId, isBusy, onBack, onConfirm } = props;
  const from = tableLabel(ticket.tableName);
  const destination = tableLabel(target?.tableName ?? to.name);
  const total = totalOf(ticket);
  const targetTotal = target ? totalOf(target) : 0;
  const isReadable = total !== null && targetTotal !== null;
  const hasDraft = ticket.draft.length > 0;

  const confirm = () => {
    if (!isReadable) return;
    const { id, tableId, tableName, openedBy, openedAt } = ticket;
    const into =
      target && hasUnpaid(target) ? { ticketId: target.id, totalSatang: targetTotal } : null;
    const operation = newTicketMove(id, saleTimeIso(), {
      from: { id: tableId, name: tableName },
      ...{ to, into, openedBy, openedAt, movedBy: sellerId, totalSatang: total },
    });
    onConfirm({ ticket, target, operation, isDraftOnly: !hasUnpaid(ticket) });
  };

  return (
    <TicketStep
      tableName={ticket.tableName}
      total={totalText(total)}
      isBusy={isBusy}
      isStep
      onBack={onBack}
      backLabel="เลือกโต๊ะ"
      heading={target ? `รวม${from} เข้า${destination}` : `ย้าย${from} ไป${destination}`}
      detail={target ? `${destination} มีลูกค้าอยู่แล้ว` : `ยอด ${totalText(total)} รายการตามไปทั้งหมด`}
      actions={
        <>
          <Button disabled={isBusy} onClick={onBack}>
            เลือกโต๊ะอื่น
          </Button>
          <Button
            variant="next"
            disabled={isBusy || !isReadable}
            onClick={({ nativeEvent }) => {
              // ปุ่มคิดเงินขึ้นมาแทนที่ปุ่มนี้
              ignoreRepeatTap(nativeEvent);
              confirm();
            }}
          >
            {isBusy ? 'กำลังบันทึก' : target ? `รวมเข้า${destination}` : `ย้ายไป${destination}`}
          </Button>
        </>
      }
    >
      {target && (
        <Card>
          <dl className={styles.facts}>
            <div>
              <dt>{destination}</dt>
              <dd>{totalText(targetTotal)}</dd>
            </div>
            <div>
              <dt>{from}</dt>
              <dd>{totalText(total)}</dd>
            </div>
            <div className={styles.sum}>
              <dt>รวมที่{destination}</dt>
              <dd>{totalText(isReadable ? total + targetTotal : null)}</dd>
            </div>
          </dl>
        </Card>
      )}
      {(hasDraft || (target && target.draft.length > 0)) && (
        <Notice>รอบที่ยังไม่สั่ง{target ? 'ของสองโต๊ะจะอยู่ด้วยกัน' : 'ตามไปด้วย'}</Notice>
      )}
      {target && (ticket.bill || target.bill) && <Notice>ส่วนลดที่ใส่ไว้จะถูกล้าง ให้ใส่ใหม่ตอนคิดเงิน</Notice>}
      {target && <Notice>รวมแล้วแยกโต๊ะกลับไม่ได้ แต่ยังแยกบิลตอนจ่ายได้</Notice>}
      {!isReadable && <Notice tone="error">แอปรุ่นนี้อ่านรายการของโต๊ะไม่ได้ จึงยังย้ายไม่ได้</Notice>}
    </TicketStep>
  );
}
