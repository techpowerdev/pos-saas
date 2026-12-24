import type { Bill } from '@pos/core';
import { type ReactNode, useEffect, useRef } from 'react';
import {
  Button,
  ChoiceGroup,
  formatBaht,
  Icon,
  IconButton,
  Notice,
  QuantityStepper,
  Snackbar,
} from '../platform/index.ts';
import type { CartChannel, CartLine } from '../sync/index.ts';
import { formatQuantity, modifierNames } from './cart.ts';
import styles from './sale.module.css';
import { type OnHandByProduct, oversoldText } from './stock.ts';

export type Snack = { message: string; onUndo?: () => void };

const FAILED_TEXTS = {
  'no-vat-rate': 'คิดเงินไม่ได้ เพราะเครื่องไม่มีอัตรา VAT ของวันนี้ รายการในบิลยังอยู่ครบ ต่อเน็ตเพื่อรับข้อมูลร้านล่าสุด',
  'bad-line': 'คิดเงินไม่ได้ เพราะมีรายการที่แอปรุ่นนี้อ่านไม่ได้ ลบรายการนั้นแล้วใส่ใหม่ หรือเปิดด้วยแอปรุ่นล่าสุด',
};

/** ผลการคิดเงิน `failed` คือข้อมูลไม่พอหรือผิด จึงห้ามเดายอด */
export type Totals =
  | { status: 'empty' }
  | { status: 'failed'; reason: keyof typeof FAILED_TEXTS }
  | { status: 'ok'; bill: Bill };

const CHANNELS = [
  { value: 'takeaway', label: 'กลับบ้าน' },
  { value: 'dine_in', label: 'กินที่ร้าน' },
] as const satisfies readonly { value: CartChannel; label: string }[];

type BillPanelProps = {
  lines: readonly CartLine[];
  /** `null` คือร้านนี้ไม่ใช้ */
  channel: CartChannel | null;
  totals: Totals;
  /** คงเหลือของสินค้าที่บิลนี้ขายเกิน */
  oversold: OnHandByProduct;
  snack: Snack | null;
  warning: ReactNode;
  onBack: () => void;
  onChannel: (channel: CartChannel) => void;
  onQuantity: (id: number, qtyMilli: number) => void;
  onRemove: (line: CartLine) => void;
  onPay: () => void;
};

export function BillPanel(props: BillPanelProps) {
  const { lines, channel, totals, oversold, snack, warning } = props;
  const { onBack, onChannel, onQuantity, onRemove, onPay } = props;
  const bill = totals.status === 'ok' ? totals.bill : null;
  const vatRateBp = bill?.vatRateBp ?? null;

  // บิลยาวเกินจอ แถวที่เพิ่งใส่ต้องเห็นเสมอ
  const list = useRef<HTMLUListElement>(null);
  const lastId = lines.at(-1)?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: เลื่อนเมื่อแถวท้ายเปลี่ยน
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [lastId]);

  return (
    <section className={styles.bill} aria-label="บิล">
      <div className={styles.phoneOnly}>
        <Button onClick={onBack}>
          <Icon name="back" />
          เพิ่มสินค้า
        </Button>
      </div>
      {channel && (
        <div className={styles.channel}>
          <ChoiceGroup
            label="กลับบ้านหรือกินที่ร้าน"
            hideLabel
            options={CHANNELS}
            value={channel}
            onChange={onChannel}
          />
        </div>
      )}
      {lines.length === 0 ? (
        <div className={styles.emptyBill}>
          <strong>บิลยังว่าง</strong>
          <span>แตะสินค้า หรือสแกนบาร์โค้ด</span>
        </div>
      ) : (
        <ul ref={list} className={styles.lines}>
          {lines.map((line, index) => {
            const amount = bill?.lines[index]?.netSatang;
            const options = modifierNames(line);
            // เมนูเดียวกันอยู่ได้หลายแถว ปุ่มจึงบอกตัวเลือกด้วย
            const title = options ? `${line.name} ${options}` : line.name;
            const onHand = oversold.get(line.productId);
            // เตือนครั้งเดียวที่แถวท้ายของสินค้านั้น
            const isLastOfProduct = !lines.some(
              ({ productId }, other) => other > index && productId === line.productId,
            );
            return (
              <li key={line.id} className={styles.line}>
                <div className={styles.lineHead}>
                  <span>{line.name}</span>
                  <span>{amount === undefined ? '–' : formatBaht(amount)}</span>
                </div>
                {options && <p className={styles.lineOptions}>{options}</p>}
                <div className={styles.lineTools}>
                  {line.sellBy === 'weight' ? (
                    <span>
                      {formatQuantity(line.qtyMilli)} {line.unitName}
                    </span>
                  ) : (
                    <QuantityStepper
                      name={title}
                      value={line.qtyMilli / 1000}
                      onChange={(value) => onQuantity(line.id, value * 1000)}
                    />
                  )}
                  {vatRateBp !== null && line.taxCategory === 'exempt' && (
                    <span className={styles.lineNote}>ยกเว้น VAT</span>
                  )}
                  <span className={styles.lineRemove}>
                    <IconButton
                      icon="bin"
                      label={`ลบ ${title}`}
                      variant="plain"
                      size="small"
                      tone="bad"
                      onClick={() => onRemove(line)}
                    />
                  </span>
                </div>
                {onHand !== undefined && isLastOfProduct && (
                  <p className={styles.lineOversold}>{oversoldText(onHand)}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <footer className={styles.billFoot}>
        <Snackbar message={snack?.message ?? null} onUndo={snack?.onUndo} />
        {warning}
        {totals.status === 'failed' && <Notice tone="error">{FAILED_TEXTS[totals.reason]}</Notice>}
        {bill && vatRateBp !== null && (
          <div className={styles.vat}>
            <span>VAT {vatRateBp / 100}% รวมในราคาแล้ว</span>
            <span>{formatBaht(bill.vatSatang)}</span>
          </div>
        )}
        <div className={styles.wideButton}>
          <Button variant="next" disabled={!bill} onClick={onPay}>
            <span>รับเงิน</span>
            <span className={styles.total}>
              {totals.status === 'failed' ? '–' : formatBaht(bill?.totalSatang ?? 0)}
            </span>
          </Button>
        </div>
      </footer>
    </section>
  );
}
