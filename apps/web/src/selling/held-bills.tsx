import { MAX_BILL_LINES } from '@pos/core';
import type { ReactNode } from 'react';
import {
  Button,
  Dialog,
  formatBaht,
  Icon,
  IconButton,
  ignoreRepeatTap,
  Notice,
} from '../platform/index.ts';
import { type HeldBill, type LocalErrorCode, MAX_HELD_BILLS, piecesInCart } from '../sync/index.ts';
import { heldAtText, heldItemsText, heldTotal } from './held-bill.ts';
import styles from './sale.module.css';
import type { SwitchFailure, SwitchName } from './use-bill-switch.ts';

type HeldBarProps = { bills: readonly HeldBill[] | null; onOpen: () => void };

/** ไม่แสดงเมื่อไม่มีบิลพัก */
export function HeldBar({ bills, onOpen }: HeldBarProps) {
  if (!bills?.length) return null;
  return (
    <button
      type="button"
      className={styles.heldBar}
      onClick={({ nativeEvent }) => {
        // จอเตี้ย ปุ่มปิดหน้าต่างขึ้นมาตรงแถบนี้พอดี
        ignoreRepeatTap(nativeEvent);
        onOpen();
      }}
    >
      <span>พักไว้ {bills.length} บิล</span>
      <span>เปิดดู</span>
    </button>
  );
}

const totalText = (bill: HeldBill) => {
  const total = heldTotal(bill);
  return total === null ? '–' : formatBaht(total);
};

type HeldBillsDialogProps = {
  bills: readonly HeldBill[];
  /** มีบิลทำอยู่ เรียกบิลอื่นแล้วใบนี้ถูกพักแทน */
  hasCart: boolean;
  isBusy: boolean;
  onRecall: (bill: HeldBill) => void;
  onDiscard: (bill: HeldBill, totalSatang: number) => void;
  onClose: () => void;
};

export function HeldBillsDialog(props: HeldBillsDialogProps) {
  const { bills, hasCart, isBusy, onRecall, onDiscard, onClose } = props;
  return (
    <Dialog title={`บิลที่พักไว้ ${bills.length} บิล`} guardBehind onClose={onClose}>
      {hasCart && <Notice>บิลที่ทำอยู่จะถูกพักไว้แทน ไม่หาย</Notice>}
      <ul className={styles.heldBills}>
        {bills.map((bill) => {
          const total = heldTotal(bill);
          const time = heldAtText(bill.heldAt);
          return (
            <li key={bill.id} className={styles.heldBill}>
              <div className={styles.lineHead}>
                <span>พักเมื่อ {time}</span>
                <span>{totalText(bill)}</span>
              </div>
              <p className={styles.lineOptions}>{heldItemsText(bill)}</p>
              {total === null && <p>แอปรุ่นนี้อ่านบิลนี้ไม่ได้ ขายบิลนี้ต่อเพื่อแก้ก่อน จึงจะลบได้</p>}
              <div className={styles.heldTools}>
                <Button
                  size="small"
                  disabled={isBusy}
                  aria-label={`ขายบิลนี้ต่อ พักเมื่อ ${time} ยอด ${totalText(bill)}`}
                  onClick={() => onRecall(bill)}
                >
                  ขายบิลนี้ต่อ
                </Button>
                <IconButton
                  icon="bin"
                  label={`ลบบิลที่พักเมื่อ ${time} ยอด ${totalText(bill)}`}
                  tone="bad"
                  size="small"
                  disabled={isBusy || total === null}
                  onClick={() => total !== null && onDiscard(bill, total)}
                />
              </div>
            </li>
          );
        })}
      </ul>
      <p className={styles.heldNote}>
        บิลที่พักอยู่ในเครื่องนี้เท่านั้น ต้องขายต่อหรือลบให้หมดก่อนปิดกะ การลบบันทึกในประวัติว่าใครทำ
      </p>
    </Dialog>
  );
}

type DiscardDialogProps = {
  bill: HeldBill;
  totalSatang: number;
  isBusy: boolean;
  onConfirm: () => void;
  onClose: () => void;
};

export function DiscardDialog(props: DiscardDialogProps) {
  const { bill, totalSatang, isBusy, onConfirm, onClose } = props;
  return (
    <Dialog title="ลบบิลที่พักไว้นี้ไหม" guardBehind onClose={onClose}>
      <div className={styles.lineHead}>
        <span>
          พักเมื่อ {heldAtText(bill.heldAt)} {piecesInCart(bill.lines)} รายการ
        </span>
        <span>{formatBaht(totalSatang)}</span>
      </div>
      <p className={styles.lineOptions}>{heldItemsText(bill)}</p>
      <p>ลบแล้วกู้คืนไม่ได้ และบันทึกในประวัติว่าใครลบ</p>
      <Button variant="danger" disabled={isBusy} onClick={onConfirm}>
        <Icon name="bin" />
        {isBusy ? 'กำลังลบ' : 'ลบบิล'}
      </Button>
      <Button disabled={isBusy} onClick={onClose}>
        เก็บไว้
      </Button>
    </Dialog>
  );
}

const FAILED_TITLES: Record<SwitchName, string> = {
  hold: 'ยังไม่ได้พักบิล',
  recall: 'ยังไม่ได้เรียกบิล',
  discard: 'ยังไม่ได้ลบบิล',
  open: 'ยังไม่ได้เปิดโต๊ะ',
  leave: 'ยังไม่ได้เก็บรายการของโต๊ะ',
  send: 'ยังไม่ได้สั่ง',
  'cancel-item': 'ยังไม่ได้ยกเลิกรายการ',
  'cancel-ticket': 'ยังไม่ได้ยกเลิกโต๊ะ',
  move: 'ยังไม่ได้ย้ายโต๊ะ',
  'forget-move': 'ยังไม่ได้บันทึกว่ารับทราบ',
  'service-charge': 'ยังไม่ได้เปลี่ยนค่าบริการ',
};

function adviceOf(code: LocalErrorCode): ReactNode {
  switch (code) {
    case 'storage_full':
      return 'พื้นที่ในเครื่องเต็ม ลบไฟล์ที่ไม่ใช้เพื่อเพิ่มที่ว่าง แล้วลองใหม่';
    case 'cart_has_payments':
      return 'บิลที่ทำอยู่รับเงินบางส่วนแล้ว ปิดบิลหรือลบยอดที่รับก่อน';
    case 'too_many_held_bills':
      return `บิลหน้าร้านที่ทำอยู่พักไม่ได้ เพราะพักครบ ${MAX_HELD_BILLS} บิลแล้ว ขายต่อหรือลบบิลเก่าก่อน`;
    case 'ticket_changed':
      return 'รายการของโต๊ะเปลี่ยนไปแล้ว ปิดหน้าต่างนี้แล้วดูรายการล่าสุดที่หน้าโต๊ะ';
    case 'ticket_full':
      return `โต๊ะนี้มีรายการครบ ${MAX_BILL_LINES} แบบแล้ว คิดเงินโต๊ะนี้ก่อน`;
    case 'device_replaced':
    case 'not_enrolled':
      return 'เครื่องนี้ถูกเปลี่ยนการจับคู่แล้ว โหลดหน้านี้ใหม่';
    default:
      return 'บันทึกลงเครื่องไม่ได้ ลองใหม่อีกครั้ง';
  }
}

type SwitchFailedDialogProps = { failure: SwitchFailure; isBusy: boolean; onClose: () => void };

export function SwitchFailedDialog({ failure, isBusy, onClose }: SwitchFailedDialogProps) {
  const { name, code, isUnknown, retry } = failure;
  const isTable = !['hold', 'recall', 'discard'].includes(name);
  return (
    <Dialog
      title={isUnknown ? 'ยังไม่แน่ใจว่าบันทึกแล้ว' : FAILED_TITLES[name]}
      guardBehind
      // แก้บิลต่อโดยไม่รู้ผล อาจได้บิลเดียวกันสองใบ
      onClose={isUnknown ? retry : onClose}
    >
      <Notice tone="error">
        {isUnknown ? 'อ่านข้อมูลในเครื่องไม่ได้ ลองใหม่ก่อนขายต่อ' : adviceOf(code)}
        {!isUnknown && (isTable ? ' รายการของโต๊ะยังอยู่ครบ' : ' บิลที่ทำอยู่และบิลที่พักยังอยู่ครบ')}
      </Notice>
      <Button variant="next" disabled={isBusy} onClick={retry}>
        {isBusy ? 'กำลังบันทึก' : 'ลองใหม่'}
      </Button>
    </Dialog>
  );
}
