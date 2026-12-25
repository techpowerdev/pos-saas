import {
  CASH_REASONS,
  type CashMoveKind,
  type CashReason,
  cashNoteSchema,
  MAX_CASH_MOVE_SATANG,
  parsePrice,
} from '@pos/core';
import { useState } from 'react';
import {
  Button,
  ChoiceGroup,
  formatBaht,
  IconButton,
  Notice,
  TextField,
} from '../platform/index.ts';
import { CASH_KIND_NAMES, CASH_REASON_LABELS, type CashMoveRequest } from '../sync/index.ts';
import styles from './shift.module.css';

export type CashMoveValues = Pick<CashMoveRequest, 'kind' | 'amountSatang' | 'reason' | 'note'>;

type CashMovePageProps = {
  isBusy: boolean;
  error: string | null;
  /** ไม่รู้ว่าบันทึกแล้วหรือยัง เปลี่ยนค่าไม่ได้ ไม่งั้นอาจได้สองรายการ */
  isUnconfirmed: boolean;
  onBack: () => void;
  onSave: (values: CashMoveValues) => void;
};

const KIND_OPTIONS = [
  { value: 'pay_out', label: 'เอาเงินออก' },
  { value: 'pay_in', label: 'ใส่เงินเข้า' },
] as const;

/** ไม่เตือนเมื่อเอาออกเกินที่ควรมี เพราะคนขายจะเดายอดที่ควรมีได้ก่อนนับ */
export function CashMovePage(props: CashMovePageProps) {
  const { isBusy, error, isUnconfirmed, onBack, onSave } = props;
  const [kind, setKind] = useState<CashMoveKind>('pay_out');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState<CashReason | null>(null);
  const [note, setNote] = useState('');
  const [showsProblems, setShowsProblems] = useState(false);
  const isLocked = isBusy || isUnconfirmed;

  const amountSatang = parsePrice(amount);
  const isAmountOk = amountSatang !== null && amountSatang > 0;
  const cleanNote = reason === 'other' ? cashNoteSchema.safeParse(note).data : null;

  const save = () => {
    if (!isAmountOk || reason === null || cleanNote === undefined) return setShowsProblems(true);
    onSave({ kind, amountSatang, reason, note: cleanNote });
  };
  return (
    <div className={styles.page}>
      <div className={styles.heading}>
        <IconButton icon="back" label="กลับ" disabled={isBusy} onClick={onBack} />
        <h1>เงินเข้า-ออก</h1>
      </div>
      <ChoiceGroup
        label="ทางของเงิน"
        hideLabel
        options={KIND_OPTIONS}
        value={kind}
        onChange={(next) => {
          if (isLocked || next === kind) return;
          setKind(next);
          setReason(null);
        }}
      />
      <TextField
        label="จำนวนเงิน"
        suffix="บาท"
        inputMode="decimal"
        autoComplete="off"
        disabled={isLocked}
        value={amount}
        error={
          showsProblems && !isAmountOk
            ? `ใส่จำนวนเงินมากกว่า 0 ไม่เกิน ${formatBaht(MAX_CASH_MOVE_SATANG)} เช่น 200 หรือ 85.50`
            : undefined
        }
        onChange={(event) => setAmount(event.target.value)}
      />
      <ChoiceGroup
        label="เพราะอะไร"
        options={CASH_REASONS[kind].map((value) => ({ value, label: CASH_REASON_LABELS[value] }))}
        value={reason}
        onChange={(next: CashReason) => {
          if (!isLocked) setReason(next);
        }}
      />
      {showsProblems && reason === null && <Notice tone="error">เลือกเหตุผลก่อนบันทึก</Notice>}
      {reason === 'other' && (
        <TextField
          label="บอกเหตุผล"
          autoComplete="off"
          maxLength={200}
          disabled={isLocked}
          value={note}
          error={showsProblems && cleanNote === undefined ? 'พิมพ์เหตุผล เช่น ค่าส่งของ' : undefined}
          onChange={(event) => setNote(event.target.value)}
        />
      )}
      <Notice>บันทึกแล้วแก้หรือลบไม่ได้ ถ้าใส่ผิดให้บันทึกอีกรายการเพื่อแก้</Notice>
      {error && <Notice tone="error">{error}</Notice>}
      <Button variant="next" disabled={isBusy} onClick={save}>
        {isBusy
          ? 'กำลังบันทึก'
          : `บันทึก${CASH_KIND_NAMES[kind]}${isAmountOk ? ` ${formatBaht(amountSatang)}` : ''}`}
      </Button>
    </div>
  );
}
