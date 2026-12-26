import {
  TICKET_CANCEL_NAMES,
  TICKET_CANCEL_REASONS,
  type TicketCancelReason,
  tableLabel,
} from '@pos/core';
import { useState } from 'react';
import {
  Button,
  ChoiceGroup,
  Dialog,
  formatBaht,
  Icon,
  Notice,
  QuantityStepper,
} from '../platform/index.ts';
import {
  mergeOrdered,
  type NewOperation,
  newItemCancel,
  newTicketCancel,
  type OpenTicket,
  type OrderedItem,
  orderedTotal,
  type TicketCancel,
} from '../sync/index.ts';
import { amountText, optionsText } from './table-text.ts';
import styles from './tables.module.css';

/** `item` เป็น `null` คือยกเลิกทั้งโต๊ะ `operation` สร้างครั้งเดียวต่อการกด ลองซ้ำจึงได้ประวัติเดียว */
export type CancelRequest = {
  ticket: OpenTicket;
  item: TicketCancel | null;
  operation: NewOperation & { payload: { totalSatang: number } };
};

type CancelDialogProps = {
  ticket: OpenTicket;
  /** `null` คือทั้งโต๊ะ */
  item: OrderedItem | null;
  sellerId: string;
  isBusy: boolean;
  onConfirm: (request: CancelRequest) => void;
  onClose: () => void;
};

const REASONS = TICKET_CANCEL_REASONS.map((value) => ({
  value,
  label: TICKET_CANCEL_NAMES[value],
}));

export function CancelDialog(props: CancelDialogProps) {
  const { ticket, item, sellerId, isBusy, onConfirm, onClose } = props;
  const [reason, setReason] = useState<TicketCancelReason | null>(null);
  const isCounted = item?.line.sellBy === 'piece' && item.remainingMilli > 1000;
  const [pieces, setPieces] = useState(1);
  const qtyMilli = isCounted ? pieces * 1000 : (item?.remainingMilli ?? 0);
  const lines = item ? [{ ...item.line, qtyMilli }] : mergeOrdered(ticket.items);
  const totalSatang = orderedTotal(lines);
  const { tableName } = ticket;
  const title = item ? `ยกเลิก ${item.line.name}` : `ยกเลิกทั้ง${tableLabel(tableName)}`;

  const confirm = () => {
    if (!reason || totalSatang === null) return;
    const audit = { staffId: sellerId, tableName, reason, totalSatang };
    if (!item) {
      const operation = newTicketCancel(ticket.id, { ...audit, itemCount: lines.length });
      return onConfirm({ ticket, item: null, operation });
    }
    const { name: itemName, unitName } = item.line;
    const operation = newItemCancel(ticket.id, { ...audit, itemName, unitName, qtyMilli });
    const cancel: TicketCancel = {
      id: operation.opId,
      ...{ ticketId: ticket.id, itemId: item.id, qtyMilli, reason },
      cancelledBy: sellerId,
      cancelledAt: operation.occurredAt,
    };
    onConfirm({ ticket, item: cancel, operation });
  };

  return (
    <Dialog title={title} guardBehind onClose={onClose}>
      <div className={styles.item}>
        {item ? (
          <span className={styles.name}>
            <strong>{tableLabel(tableName)}</strong>
            {optionsText(item.line) && <span>{optionsText(item.line)}</span>}
          </span>
        ) : (
          <strong>{lines.length} รายการ</strong>
        )}
        <strong>{totalSatang === null ? '–' : formatBaht(totalSatang)}</strong>
      </div>
      {isCounted && item && (
        <div className={styles.item}>
          <span>จำนวนที่ยกเลิก</span>
          <QuantityStepper
            name={item.line.name}
            value={pieces}
            max={item.remainingMilli / 1000}
            onChange={setPieces}
          />
        </div>
      )}
      {item && !isCounted && <p>จำนวน {amountText(item.line, qtyMilli)}</p>}
      {!item && ticket.draft.length > 0 && <Notice>รอบที่ยังไม่สั่งจะหายไปด้วย</Notice>}
      <ChoiceGroup label="เหตุผล" options={REASONS} value={reason} onChange={setReason} />
      {totalSatang === null && <Notice tone="error">แอปรุ่นนี้อ่านรายการนี้ไม่ได้ จึงยังยกเลิกไม่ได้</Notice>}
      <p className={styles.detail}>
        {ticket.bill && 'ส่วนลดที่ใส่ไว้จะถูกล้าง '}ยกเลิกแล้วย้อนกลับไม่ได้ และบันทึกในประวัติว่าใครยกเลิก
      </p>
      <Button
        variant="danger"
        disabled={isBusy || !reason || totalSatang === null}
        onClick={confirm}
      >
        <Icon name="bin" />
        {isBusy ? 'กำลังยกเลิก' : item ? 'ยืนยันยกเลิกรายการ' : 'ยืนยันยกเลิกทั้งโต๊ะ'}
      </Button>
    </Dialog>
  );
}
