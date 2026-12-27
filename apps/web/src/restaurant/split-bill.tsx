import {
  MAX_BILL_LINES,
  MAX_PAYMENTS,
  type ServiceChargeRule,
  serviceChargeLabel,
  shareEqually,
  tableLabel,
  tableServiceCharge,
} from '@pos/core';
import { useEffect, useRef } from 'react';
import {
  Button,
  Card,
  ChoiceButton,
  ChoiceGroup,
  formatBaht,
  Icon,
  ignoreRepeatTap,
  Notice,
  QuantityStepper,
} from '../platform/index.ts';
import {
  billTotal,
  type ChosenItem,
  chooseItems,
  mergeOrdered,
  type OpenTicket,
  onlyChosen,
  orderedTotal,
  payableTotal,
  type SplitRow,
  splitGroups,
} from '../sync/index.ts';
import { amountText, optionsText } from './table-text.ts';
import styles from './tables.module.css';

/** วิธีคิดเงินครั้งนี้ `items` เป็น `null` คือทั้งโต๊ะ `people` มีค่าเมื่อหารเท่ากัน */
export type PayPlan = { items: ChosenItem[] | null; people: number | null };
export const WHOLE_TABLE: PayPlan = { items: null, people: null };

/** สิ่งที่เลือกค้างอยู่ จำนวนตามรหัสแถว หน่วย 1/1000 */
export type SplitDraft = {
  by: 'items' | 'people';
  wanted: Readonly<Record<string, number>>;
  people: number;
};
export const NEW_SPLIT: SplitDraft = { by: 'items', wanted: {}, people: 2 };

const totalText = (satang: number | null) => (satang === null ? '–' : formatBaht(satang));
const WAYS = [
  { value: 'items', label: 'เลือกรายการ' },
  { value: 'people', label: 'หารเท่ากัน' },
] as const;

type SplitBillProps = {
  ticket: OpenTicket;
  draft: SplitDraft;
  serviceCharge: ServiceChargeRule;
  isBusy: boolean;
  /** กำลังจองคิดเงินกับเซิร์ฟเวอร์ */
  isClaiming: boolean;
  onChange: (draft: SplitDraft) => void;
  onBack: () => void;
  onPay: (plan: PayPlan) => void;
};

/** เลือกว่าบิลนี้เก็บเงินรายการไหน หรือหารทั้งโต๊ะเท่ากัน (ADR R4-02) */
export function SplitBill(props: SplitBillProps) {
  const { ticket, draft, serviceCharge, isBusy, isClaiming, onChange, onBack, onPay } = props;
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  const label = tableLabel(ticket.tableName);
  const isByItems = draft.by === 'items';
  const groups = splitGroups(ticket.items);
  const chosen = chooseItems(groups, draft.wanted);
  const chosenLines = mergeOrdered(onlyChosen(ticket.items, chosen) ?? []);
  const tableLines = mergeOrdered(ticket.items);
  const tableTotal = orderedTotal(tableLines);
  const chosenTotal = orderedTotal(chosenLines);
  const wholeTotal = payableTotal(ticket.items, ticket.bill, serviceCharge);
  const shares = wholeTotal === null ? null : shareEqually(wholeTotal, draft.people);
  const billLines = isByItems ? chosenLines : tableLines;
  const { serviceChargeBp } = tableServiceCharge(serviceCharge, billLines);
  const isTooLong = billLines.length > MAX_BILL_LINES;
  const rows = groups.flatMap((group) => group.rows);
  const isShort = Object.entries(draft.wanted).some(
    ([key, qtyMilli]) => qtyMilli > (rows.find((row) => row.key === key)?.line.qtyMilli ?? 0),
  );
  const { bill } = ticket;
  const hasDiscount = bill !== null && (bill.discount || bill.lines.some((line) => line.discount));

  /** ตัดจำนวนที่ไม่มีแล้วทิ้งเมื่อคนขายเลือกต่อ */
  const choose = (changes: Record<string, number>) => {
    const wanted = rows.flatMap(({ key, line }) => {
      const qtyMilli = Math.min(changes[key] ?? draft.wanted[key] ?? 0, line.qtyMilli);
      return qtyMilli > 0 ? [[key, qtyMilli] as const] : [];
    });
    onChange({ ...draft, wanted: Object.fromEntries(wanted) });
  };
  const chooseAll = (wanted: readonly SplitRow[], isChosen: boolean) =>
    choose(Object.fromEntries(wanted.map(({ key, line }) => [key, isChosen ? line.qtyMilli : 0])));

  return (
    <section className={styles.detailPane} aria-label={`แยกบิล ${label}`}>
      <div>
        <Button
          size="small"
          disabled={isBusy}
          onClick={({ nativeEvent }) => {
            ignoreRepeatTap(nativeEvent);
            onBack();
          }}
        >
          <Icon name="back" size={20} />
          {label}
        </Button>
      </div>
      <header>
        <h1 ref={title} tabIndex={-1}>
          แยกบิล {label}
        </h1>
        <p className={styles.detail}>
          ยังไม่จ่าย {totalText(tableTotal)}
          {serviceCharge.rateBp > 0 && ` ยังไม่รวม${serviceChargeLabel(serviceCharge.rateBp)}`}
        </p>
      </header>
      <ChoiceGroup
        label="วิธีแยกบิล"
        hideLabel
        options={WAYS}
        value={draft.by}
        onChange={(by) => onChange({ ...draft, by })}
      />
      <div className={styles.rounds}>
        {isByItems ? (
          groups.map(({ tableName, rows }) => {
            const isAll = rows.every(({ key, line }) => draft.wanted[key] === line.qtyMilli);
            const from = tableName === null ? 'ไม่บอกโต๊ะ' : tableLabel(tableName);
            return (
              <section key={tableName ?? ''} aria-label={`รายการของ${from}`}>
                {groups.length > 1 && (
                  <div className={styles.item}>
                    <h2 className={styles.roundHead}>สั่งที่{from}</h2>
                    <ChoiceButton
                      selected={isAll}
                      disabled={isBusy}
                      onClick={() => chooseAll(rows, !isAll)}
                    >
                      เลือกทั้งหมดของ{from}
                    </ChoiceButton>
                  </div>
                )}
                <ul className={styles.orderedItems}>
                  {rows.map((row) => (
                    <ChoiceRow
                      key={row.key}
                      row={row}
                      chosenMilli={Math.min(draft.wanted[row.key] ?? 0, row.line.qtyMilli)}
                      isBusy={isBusy}
                      onChoose={(qtyMilli) => choose({ [row.key]: qtyMilli })}
                    />
                  ))}
                </ul>
              </section>
            );
          })
        ) : (
          <>
            <Card>
              <div className={styles.item}>
                <strong>กี่คน</strong>
                <QuantityStepper
                  name="คน"
                  value={draft.people}
                  min={2}
                  max={MAX_PAYMENTS}
                  onChange={(people) => onChange({ ...draft, people })}
                />
              </div>
            </Card>
            {shares && (
              <Card>
                <dl className={styles.facts}>
                  {shares.map((share, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: ลำดับคนคือตัวตนของแถว
                    <div key={index}>
                      <dt>คนที่ {index + 1}</dt>
                      <dd>{formatBaht(share)}</dd>
                    </div>
                  ))}
                  <div className={styles.sum}>
                    <dt>รวม</dt>
                    <dd>{totalText(wholeTotal)}</dd>
                  </div>
                </dl>
              </Card>
            )}
            {wholeTotal !== null && !shares && (
              <Notice tone="error">ยอดน้อยเกินไป บางคนจะไม่ต้องจ่าย ลดจำนวนคนก่อน</Notice>
            )}
            <Notice>
              ได้บิลเดียวและใบเสร็จใบเดียว ถ้าแต่ละคนต้องการใบเสร็จของตัวเอง ให้ใช้ "เลือกรายการ"
              ถ้าใส่ส่วนลดในหน้าถัดไป ยอดของแต่ละคนคิดหลังส่วนลด
            </Notice>
          </>
        )}
      </div>
      <footer className={styles.detailFoot}>
        {isByItems && isShort && (
          <Notice tone="error">เครื่องอื่นคิดเงินหรือยกเลิกรายการที่เลือกไว้ จำนวนถูกลดแล้ว ดูยอดก่อนคิดเงิน</Notice>
        )}
        {isByItems && hasDiscount && <Notice>ส่วนลดที่ใส่ไว้ทั้งโต๊ะจะถูกล้าง ใส่ใหม่ได้ในแต่ละบิล</Notice>}
        {isTooLong && <Notice tone="error">หนึ่งบิลมีได้ไม่เกิน {MAX_BILL_LINES} แบบ แยกเป็นหลายบิล</Notice>}
        {(tableTotal === null || wholeTotal === null) && (
          <Notice tone="error">แอปรุ่นนี้อ่านรายการของโต๊ะไม่ได้ จึงยังคิดเงินไม่ได้</Notice>
        )}
        {isByItems && (
          <p className={styles.item}>
            เหลือที่โต๊ะ{' '}
            <strong>
              {totalText(
                tableTotal === null || chosenTotal === null ? null : tableTotal - chosenTotal,
              )}
            </strong>
          </p>
        )}
        {serviceChargeBp > 0 && (
          <p className={styles.detail}>
            {isByItems ? 'ยอดบนปุ่ม' : 'ยอดของแต่ละคน'}รวม{serviceChargeLabel(serviceChargeBp)} แล้ว
          </p>
        )}
        <Button
          variant="next"
          disabled={
            isBusy || isTooLong || (isByItems ? !chosen.length || chosenTotal === null : !shares)
          }
          onClick={({ nativeEvent }) => {
            // ปุ่มรับเงินขึ้นมาแทนที่ปุ่มนี้
            ignoreRepeatTap(nativeEvent);
            onPay(
              isByItems ? { items: chosen, people: null } : { items: null, people: draft.people },
            );
          }}
        >
          {isClaiming
            ? 'กำลังเช็กกับเครื่องอื่น'
            : isByItems
              ? `คิดเงินบิลนี้ ${totalText(billTotal(chosenLines, serviceCharge))}`
              : `รับเงินทีละคน ${totalText(wholeTotal)}`}
        </Button>
      </footer>
    </section>
  );
}

type ChoiceRowProps = {
  row: SplitRow;
  chosenMilli: number;
  isBusy: boolean;
  onChoose: (qtyMilli: number) => void;
};

/** ชิ้นเดียวหรือของที่ชั่งเลือกได้ทั้งแถว หลายชิ้นเลือกจำนวน */
function ChoiceRow({ row: { line }, chosenMilli, isBusy, onChoose }: ChoiceRowProps) {
  const isCounted = line.sellBy === 'piece' && line.qtyMilli > 1000;
  const options = optionsText(line);
  const isChosen = chosenMilli > 0;
  const name = options ? `${line.name} ${options}` : line.name;
  return (
    <li>
      <span className={styles.name}>
        <strong>{line.name}</strong>
        <span>
          {options && `${options} `}
          {isCounted
            ? `มี ${amountText(line, line.qtyMilli)} ชิ้นละ ${totalText(orderedTotal([{ ...line, qtyMilli: 1000 }]))}`
            : `${line.sellBy === 'weight' ? `${amountText(line, line.qtyMilli)} ` : ''}${totalText(orderedTotal([line]))}`}
        </span>
      </span>
      {isCounted ? (
        <QuantityStepper
          name={name}
          value={chosenMilli / 1000}
          min={0}
          max={line.qtyMilli / 1000}
          onChange={(pieces) => {
            if (!isBusy) onChoose(pieces * 1000);
          }}
        />
      ) : (
        <ChoiceButton
          selected={isChosen}
          disabled={isBusy}
          onClick={() => onChoose(isChosen ? 0 : line.qtyMilli)}
        >
          {isChosen ? 'เลือกแล้ว' : 'เลือก'}
          <span className={styles.srOnly}> {name}</span>
        </ChoiceButton>
      )}
    </li>
  );
}
