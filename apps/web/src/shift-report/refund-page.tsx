import {
  METHOD_NAMES,
  REFUND_METHOD_NAMES,
  REFUND_METHODS,
  REFUND_REASON_NAMES,
  REFUND_REASONS,
  type RefundMethod,
  type RefundReason,
} from '@pos/core';
import { useId, useState } from 'react';
import {
  Button,
  ChoiceButton,
  ChoiceGroup,
  formatBaht,
  formatQuantity,
  IconButton,
  Notice,
  QuantityStepper,
} from '../platform/index.ts';
import { type BillDetail, saleTimeIso, timeText } from '../sync/index.ts';
import styles from './bills.module.css';
import {
  type DraftLine,
  draftLines,
  type GoodsState,
  goodsAfter,
  goodsState,
  NO_GOODS_CHOICE,
  type Picked,
  pickAll,
  pickedLines,
  pickedMilli,
  refundTotal,
  usualMethod,
} from './refund-draft.ts';
import type { RefundState } from './use-refund.ts';

const METHOD_OPTIONS = REFUND_METHODS.map((value) => ({
  value,
  label: value === 'cash' ? METHOD_NAMES.cash : REFUND_METHOD_NAMES[value],
}));
const REASON_OPTIONS = REFUND_REASONS.map((value) => ({
  value,
  label: REFUND_REASON_NAMES[value],
}));
const GOODS_OPTIONS = [
  { value: 'fresh', label: 'ยังไม่ได้ทำ หรือขายต่อได้' },
  { value: 'used', label: 'ทำหรือใช้ไปแล้ว' },
] as const satisfies { value: GoodsState; label: string }[];

type LineRowProps = {
  line: DraftLine;
  value: number;
  isLocked: boolean;
  onChange: (qtyMilli: number) => void;
};

function LineRow({ line, value, isLocked, onChange }: LineRowProps) {
  const { name, modifiers, leftMilli, unitName, isWhole } = line;
  const left = `${formatQuantity(leftMilli)}${isWhole ? ` ${unitName}` : ''}`;
  return (
    <li>
      <div>
        <strong>{name}</strong>
        {modifiers && <small>{modifiers}</small>}
        <small>{leftMilli === 0 ? 'คืนครบแล้ว' : `คืนได้ ${left}`}</small>
      </div>
      {leftMilli > 0 &&
        (isWhole ? (
          <ChoiceButton
            selected={value > 0}
            disabled={isLocked}
            onClick={() => onChange(value > 0 ? 0 : leftMilli)}
          >
            คืน {left}
          </ChoiceButton>
        ) : (
          <QuantityStepper
            name={name}
            value={value / 1000}
            min={isLocked ? value / 1000 : 0}
            max={isLocked ? value / 1000 : leftMilli / 1000}
            onChange={(count) => onChange(count * 1000)}
          />
        ))}
    </li>
  );
}

type RefundPageProps = {
  bill: BillDetail;
  shiftId: string;
  state: RefundState;
  onBack: () => void;
};

/** เลือกสิ่งที่จะคืน เจ้าของต้องใส่ PIN ก่อนบันทึกเสมอ แม้เจ้าของใช้เครื่องอยู่ */
export function RefundPage({ bill, shiftId, state, onBack }: RefundPageProps) {
  const { order, orderId, documentNo, refunded, otherRegister } = bill;
  const [picked, setPicked] = useState<Picked>({});
  const [method, setMethod] = useState<RefundMethod>(() => usualMethod(order.payments));
  const [reason, setReason] = useState<RefundReason | null>(null);
  const [goodsChoice, setGoodsChoice] = useState(NO_GOODS_CHOICE);
  const goods = goodsState(goodsChoice);
  const [showsProblems, setShowsProblems] = useState(false);
  const headingId = useId();
  const isLocked = state.isBusy || state.isUncertain;

  const lines = draftLines(bill);
  const request = pickedLines(picked, lines);
  const isAll = lines.every((line) => pickedMilli(picked, line) === line.leftMilli);
  const totalSatang = request.length === 0 ? 0 : refundTotal(bill, request);
  const change = (work: () => void) => {
    if (isLocked) return;
    state.clearError();
    work();
  };

  const submit = () => {
    if (request.length === 0 || reason === null || goods === null) return setShowsProblems(true);
    if (totalSatang === null) return;
    const choice = { bill, orderId, shiftId, method, reason, totalSatang };
    state.submit({ ...choice, lines: request, restock: goods === 'fresh' });
  };
  return (
    <div className={styles.side}>
      <div className={styles.heading}>
        <IconButton icon="back" label="กลับ" disabled={isLocked} onClick={onBack} />
        <h1>คืนเงิน {documentNo}</h1>
      </div>
      <section className={styles.side} aria-labelledby={headingId}>
        <div className={styles.rowHeading}>
          <h2 id={headingId}>คืนรายการไหน</h2>
          <ChoiceButton
            selected={isAll}
            disabled={isLocked}
            onClick={() => change(() => setPicked(isAll ? {} : pickAll(lines)))}
          >
            {refunded.length === 0 ? 'ทั้งบิล' : 'ทั้งหมดที่เหลือ'}
          </ChoiceButton>
        </div>
        <ul className={styles.lines}>
          {lines.map((line) => (
            <LineRow
              key={line.lineNo}
              line={line}
              value={pickedMilli(picked, line)}
              isLocked={isLocked}
              onChange={(qtyMilli) =>
                change(() => setPicked({ ...picked, [line.lineNo]: qtyMilli }))
              }
            />
          ))}
        </ul>
      </section>
      <ChoiceGroup
        label="คืนทางไหน"
        options={METHOD_OPTIONS}
        value={method}
        onChange={(next) => change(() => setMethod(next))}
      />
      <ChoiceGroup
        label="เพราะอะไร"
        options={REASON_OPTIONS}
        value={reason}
        onChange={(next) =>
          change(() => {
            if (next !== reason) setGoodsChoice(goodsAfter(next, goodsChoice));
            setReason(next);
          })
        }
      />
      <ChoiceGroup
        label="ของที่คืนเป็นแบบไหน"
        options={GOODS_OPTIONS}
        value={goods}
        onChange={(next) => change(() => setGoodsChoice({ answer: next, isAssumed: false }))}
      />
      {showsProblems && request.length === 0 && <Notice tone="error">เลือกรายการที่จะคืนก่อน</Notice>}
      {showsProblems && reason === null && <Notice tone="error">เลือกเหตุผลก่อนคืนเงิน</Notice>}
      {showsProblems && goods === null && (
        <Notice tone="error">เลือกว่าของที่คืนทำหรือใช้ไปแล้วหรือยัง</Notice>
      )}
      {totalSatang === null && (
        <Notice tone="error">แอปรุ่นนี้คิดยอดคืนของบิลนี้ไม่ได้ อัปเดตแอปแล้วลองใหม่</Notice>
      )}
      {state.error && <Notice tone="error">{state.error}</Notice>}
      {otherRegister?.isSilent && (
        <Notice tone="error">
          {otherRegister.name} ที่ขายบิลนี้
          {otherRegister.lastSeenAt
            ? `ไม่ได้ต่อเน็ตตั้งแต่ ${timeText(otherRegister.lastSeenAt, saleTimeIso())}`
            : 'ยังไม่เคยต่อเน็ต'}{' '}
          อาจคืนเงินบิลนี้ไปแล้วแต่ยังไม่ส่ง ถามคนที่จุดนั้นก่อน
        </Notice>
      )}
      <p className={styles.detail}>เจ้าของต้องใส่ PIN ทุกครั้ง</p>
      {state.isUncertain ? (
        <Button variant="next" disabled={state.isBusy} onClick={state.checkAgain}>
          {state.isBusy ? 'กำลังตรวจ' : 'ตรวจอีกครั้ง'}
        </Button>
      ) : (
        <Button
          variant="commit-danger"
          disabled={state.isBusy || totalSatang === null}
          onClick={submit}
        >
          {state.isChecking
            ? 'กำลังดูยอดล่าสุด'
            : `${REFUND_METHOD_NAMES[method]} ${formatBaht(totalSatang ?? 0)}`}
        </Button>
      )}
    </div>
  );
}
