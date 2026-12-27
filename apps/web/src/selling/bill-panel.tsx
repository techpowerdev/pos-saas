import {
  type Bill,
  type Discount,
  serviceChargeLabel,
  type TableServiceCharge,
  tableLabel,
} from '@pos/core';
import { type ReactNode, useEffect, useRef } from 'react';
import {
  Button,
  ChoiceGroup,
  formatBaht,
  Icon,
  IconButton,
  ignoreRepeatTap,
  Notice,
  QuantityStepper,
  Snackbar,
} from '../platform/index.ts';
import type { CartChannel, CartLine, CartTable } from '../sync/index.ts';
import { formatQuantity, modifierNames } from './cart.ts';
import { discountText } from './discount.ts';
import styles from './sale.module.css';
import { type OnHandByProduct, oversoldText } from './stock.ts';

export type Snack = { message: string; onUndo?: () => void };

const FAILED_TEXTS = {
  'no-vat-rate': 'คิดเงินไม่ได้ เพราะเครื่องไม่มีอัตรา VAT ของวันนี้ รายการในบิลยังอยู่ครบ ต่อเน็ตเพื่อรับข้อมูลร้านล่าสุด',
  'bad-discount': 'คิดเงินไม่ได้ เพราะแอปรุ่นนี้อ่านส่วนลดทั้งบิลไม่ได้ เอาส่วนลดออกแล้วใส่ใหม่ หรือเปิดด้วยแอปรุ่นล่าสุด',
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
  /** โต๊ะของบิลนี้ รอบที่กำลังสั่งยังไม่มีส่วนลด และบิลที่คิดเงินแก้รายการไม่ได้ */
  table: CartTable | null;
  lines: readonly CartLine[];
  /** `null` คือร้านนี้ไม่ใช้ */
  channel: CartChannel | null;
  totals: Totals;
  /** คงเหลือของสินค้าที่บิลนี้ขายเกิน */
  oversold: OnHandByProduct;
  snack: Snack | null;
  warning: ReactNode;
  /** หน้าสั่งด้วยมือเดียว ปุ่มกลับไปเลือกเมนูอยู่ข้างปุ่มสั่ง */
  isOneHand: boolean;
  onBack: () => void;
  onChannel: (channel: CartChannel) => void;
  onQuantity: (id: number, qtyMilli: number) => void;
  onRemove: (line: CartLine) => void;
  /** ส่วนลดทั้งบิล */
  discount: Discount | null;
  /** ส่วนลดเกินเพดานและเจ้าของยังไม่ได้อนุมัติบิลนี้ */
  isApprovalMissing: boolean;
  /** `null` คือลดทั้งบิล */
  onDiscount: (line: CartLine | null) => void;
  onClearDiscount: () => void;
  /** ค่าบริการของบิลโต๊ะ */
  serviceCharge: TableServiceCharge;
  /** `true` คือไม่คิดค่าบริการในบิลนี้ */
  onWaive: (isWaived: boolean) => void;
  onHold: () => void;
  /** กำลังพักหรือเรียกบิล */
  isBusy: boolean;
  onPay: () => void;
};

export function BillPanel(props: BillPanelProps) {
  const { lines, channel, totals, oversold, snack, warning } = props;
  const { onBack, onChannel, onQuantity, onRemove, onHold, isBusy, onPay } = props;
  const { isOneHand } = props;
  const { discount, isApprovalMissing, onDiscount, onClearDiscount } = props;
  const bill = totals.status === 'ok' ? totals.bill : null;
  const vatRateBp = bill?.vatRateBp ?? null;
  const { table, serviceCharge, onWaive } = props;
  const isOrdering = table?.mode === 'order';
  const isPaying = table?.mode === 'pay';

  // บิลยาวเกินจอ แถวที่เพิ่งใส่ต้องเห็นเสมอ
  const list = useRef<HTMLUListElement>(null);
  const lastId = lines.at(-1)?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: เลื่อนเมื่อแถวท้ายเปลี่ยน
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [lastId]);

  return (
    <section className={styles.bill} aria-label="บิล" data-one-hand={isOneHand ? '' : undefined}>
      {!isPaying && !isOneHand && (
        <div className={styles.phoneOnly}>
          <Button onClick={onBack}>
            <Icon name="back" />
            เพิ่มสินค้า
          </Button>
        </div>
      )}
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
          <strong>{isOrdering ? 'รอบนี้ยังว่าง' : 'บิลยังว่าง'}</strong>
          <span>แตะสินค้า หรือสแกนบาร์โค้ด</span>
        </div>
      ) : (
        <ul ref={list} className={styles.lines}>
          {lines.map((line, index) => {
            // ราคาเต็ม ส่วนลดอยู่บรรทัดของตัวเอง ยอดในแถวจึงไม่ขยับตามส่วนลดทั้งบิล
            const amounts = bill?.lines[index];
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
                  <span>{amounts ? formatBaht(amounts.grossSatang) : '–'}</span>
                </div>
                {options && <p className={styles.lineOptions}>{options}</p>}
                {line.discount && amounts && (
                  <p className={styles.discountRow}>
                    <span>ลด {discountText(line.discount)}</span>
                    <span>−{formatBaht(amounts.lineDiscountSatang)}</span>
                  </p>
                )}
                <div className={styles.lineTools}>
                  {line.sellBy === 'weight' ? (
                    <span>
                      {formatQuantity(line.qtyMilli)} {line.unitName}
                    </span>
                  ) : isPaying ? (
                    <span>จำนวน {line.qtyMilli / 1000}</span>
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
                  <span className={styles.lineButtons}>
                    {!isOrdering && (
                      <IconButton
                        icon="tag"
                        label={`ลดราคา ${title}`}
                        variant="plain"
                        size="small"
                        disabled={!bill || isBusy}
                        onClick={({ nativeEvent }) => {
                          ignoreRepeatTap(nativeEvent);
                          onDiscount(line);
                        }}
                      />
                    )}
                    {!isPaying && (
                      <IconButton
                        icon="bin"
                        label={`ลบ ${title}`}
                        variant="plain"
                        size="small"
                        tone="bad"
                        onClick={() => onRemove(line)}
                      />
                    )}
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
        {totals.status === 'failed' && totals.reason === 'bad-discount' && (
          <Button size="small" onClick={onClearDiscount}>
            เอาส่วนลดออก
          </Button>
        )}
        {bill && bill.serviceChargeSatang > 0 && (
          <div className={styles.amountRow}>
            <span>รวมรายการ</span>
            <span>{formatBaht(bill.itemsSatang)}</span>
          </div>
        )}
        {bill && discount && (
          <div className={styles.discountRow}>
            <span>ลดทั้งบิล</span>
            <span>−{formatBaht(bill.billDiscountSatang)}</span>
          </div>
        )}
        {bill && <ServiceCharge {...{ bill, serviceCharge, isBusy, onWaive }} />}
        {lines.length > 0 && !isOrdering && (
          <div className={styles.billTools}>
            {bill && (
              <Button
                size="small"
                onClick={({ nativeEvent }) => {
                  // แป้นตัวเลขของหน้าต่างส่วนลดเปิดทับตรงปุ่มนี้บนจอเตี้ย
                  ignoreRepeatTap(nativeEvent);
                  onDiscount(null);
                }}
              >
                <Icon name="tag" size={20} />
                ส่วนลด{discount && ` ${discountText(discount)}`}
              </Button>
            )}
            {!table && (
              <Button
                size="small"
                disabled={isBusy}
                onClick={({ nativeEvent }) => {
                  // พักแล้วจอเปลี่ยน การแตะซ้ำต้องไม่ใส่สินค้าลงบิลใหม่
                  ignoreRepeatTap(nativeEvent);
                  onHold();
                }}
              >
                พักบิล
              </Button>
            )}
          </div>
        )}
        {bill && vatRateBp !== null && (
          <div className={styles.vat}>
            <span>VAT {vatRateBp / 100}% รวมในราคาแล้ว</span>
            <span>{formatBaht(bill.vatSatang)}</span>
          </div>
        )}
        {isApprovalMissing && <Notice icon="lock">ต้องให้เจ้าของอนุมัติส่วนลดก่อนรับเงิน</Notice>}
        <div className={isOneHand ? `${styles.wideButton} ${styles.nextRow}` : styles.wideButton}>
          {isOneHand && (
            <Button
              disabled={isBusy}
              onClick={({ nativeEvent }) => {
                // ปุ่มกลับหน้าโต๊ะขึ้นมาแทนที่ปุ่มนี้
                ignoreRepeatTap(nativeEvent);
                onBack();
              }}
            >
              เพิ่มเมนู
            </Button>
          )}
          <Button
            variant="next"
            disabled={!bill || isBusy}
            onClick={({ nativeEvent }) => {
              // ปุ่มปิดบิลหรือหน้าใส่ PIN เปิดทับตรงปุ่มนี้
              ignoreRepeatTap(nativeEvent);
              onPay();
            }}
          >
            <span>{isOrdering ? `สั่งเข้า${tableLabel(table.tableName)}` : 'รับเงิน'}</span>
            <span className={styles.total}>
              {totals.status === 'failed' ? '–' : formatBaht(bill?.totalSatang ?? 0)}
            </span>
          </Button>
        </div>
      </footer>
    </section>
  );
}

type ServiceChargeProps = Pick<BillPanelProps, 'serviceCharge' | 'isBusy' | 'onWaive'> & {
  bill: Bill;
};

/** ลูกค้าไม่ยอมจ่ายค่าบริการได้ คนขายจึงกดไม่คิดได้เอง และเจ้าของเห็นในประวัติ (ADR R5-01) */
function ServiceCharge({ bill, serviceCharge, isBusy, onWaive }: ServiceChargeProps) {
  const { status, rateBp } = serviceCharge;
  const label = serviceChargeLabel(rateBp);
  // บิล 0 บาทไม่มีค่าบริการให้เลือก
  if (status === 'none' || bill.itemsSatang === bill.billDiscountSatang) return null;
  if (status === 'exempt') {
    return <p className={styles.serviceNote}>ไม่คิด{label} เพราะบิลนี้มีสินค้ายกเว้น VAT</p>;
  }
  const isWaived = status === 'waived';
  return (
    <div className={styles.amountRow}>
      <span>{isWaived ? `ไม่คิด${label}` : label}</span>
      <span className={styles.serviceAmount}>
        <Button
          size="small"
          disabled={isBusy}
          aria-label={isWaived ? `กลับมาคิด${label}` : `ไม่คิด${label}`}
          onClick={({ nativeEvent }) => {
            // แตะซ้ำที่เดิมจะกลับเป็นค่าเดิม
            ignoreRepeatTap(nativeEvent);
            onWaive(!isWaived);
          }}
        >
          {isWaived ? 'กลับมาคิด' : 'ไม่คิด'}
        </Button>
        {formatBaht(bill.serviceChargeSatang)}
      </span>
    </div>
  );
}
