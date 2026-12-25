import {
  type Bill,
  MAX_PROMPTPAY_SATANG,
  type PaymentAmount,
  type Promptpay,
  paymentTotals,
  promptpayPayload,
  receivePayment,
} from '@pos/core';
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import {
  Button,
  ChoiceGroup,
  Dialog,
  formatBaht,
  Icon,
  IconButton,
  ignoreRepeatTap,
  Keypad,
  Notice,
  QrCode,
} from '../platform/index.ts';
import { type CartLine, type CartPayment, useOffline } from '../sync/index.ts';
import { formatQuantity, modifierNames } from './cart.ts';
import styles from './payment.module.css';
import sale from './sale.module.css';
import { addCash, CASH_BAHT, exactTender, NO_TENDER, typeBaht } from './tender.ts';
import type { CheckoutState } from './use-checkout.ts';

export const METHOD_NAMES = { cash: 'เงินสด', promptpay: 'พร้อมเพย์', transfer: 'โอน', card: 'บัตร' };
type Method = PaymentAmount['method'];
const METHODS = (['cash', 'promptpay', 'transfer', 'card'] as const).map((value) => ({
  value,
  label: METHOD_NAMES[value],
}));

/** สิ่งที่คนขายต้องเห็นก่อนกด เพราะแอปไม่ได้เชื่อมกับธนาคารหรือเครื่องรูดบัตร */
const CONFIRM = {
  cash: { prefix: '', advice: null },
  promptpay: {
    prefix: 'เห็นเงินเข้าแล้ว ',
    advice: 'ดูว่าเงินเข้าในแอปธนาคารของร้านก่อนปิดบิลหรือเปลี่ยนวิธี อย่าดูจากสลิปอย่างเดียว',
  },
  transfer: {
    prefix: 'เห็นเงินเข้าแล้ว ',
    advice: 'ดูว่าเงินเข้าในแอปธนาคารของร้าน อย่าดูจากสลิปอย่างเดียว',
  },
  card: {
    prefix: 'รูดบัตรผ่านแล้ว ',
    advice: 'ดูว่าเครื่องรูดบัตรขึ้นว่าสำเร็จ ห้ามจดเลขบัตรของลูกค้า',
  },
};

type PaymentPageProps = {
  lines: readonly CartLine[];
  /** `null` คือคิดเงินไม่ได้ */
  bill: Bill | null;
  checkout: CheckoutState;
  /** `null` คือร้านยังไม่ใช้พร้อมเพย์ */
  promptpay: Promptpay | null;
  /** มีคนสแกนสินค้าระหว่างรับเงิน */
  scanRejected: boolean;
  warning: ReactNode;
  onBack: () => void;
};

export function PaymentPage(props: PaymentPageProps) {
  const { lines, bill, checkout, promptpay, scanRejected, warning, onBack } = props;
  const { payments, isBusy, isUncertain, error } = checkout;
  const isOffline = useOffline();
  const [method, setMethod] = useState<Method>('cash');
  /** บัญชีตอนที่เลือกพร้อมเพย์ ข้อมูลร้านชุดใหม่จึงไม่เปลี่ยน QR ขณะลูกค้าสแกน */
  const [account, setAccount] = useState<Promptpay | null>(null);
  /** ปิดบิลไม่สำเร็จหลังเงินเข้า ลูกค้าต้องไม่สแกนจ่ายซ้ำ */
  const [isQrHidden, setIsQrHidden] = useState(false);
  const [tender, setTender] = useState(NO_TENDER);
  const [removing, setRemoving] = useState<CartPayment | null>(null);
  const lastTap = useRef<MouseEvent['nativeEvent'] | null>(null);

  const totalSatang = bill?.totalSatang ?? 0;
  const { remainingSatang } = paymentTotals(totalSatang, payments);
  const isPaid = bill !== null && remainingSatang === 0;
  const offer = { totalSatang, payments, method, offeredSatang: tender.satang };
  const next = bill && receivePayment(offer);
  const after = next ? paymentTotals(totalSatang, [...payments, next]) : null;
  const isLocked = isBusy || isUncertain;

  const canUsePromptpay = promptpay !== null && remainingSatang <= MAX_PROMPTPAY_SATANG;
  const choose = (wanted: Method) => {
    // ร้านอาจเลิกใช้พร้อมเพย์ขณะที่ QR เปิดอยู่
    const value = wanted === 'promptpay' && !canUsePromptpay ? 'cash' : wanted;
    setIsQrHidden(false);
    setMethod(value);
    setAccount(value === 'promptpay' ? promptpay : null);
    setTender(value === 'cash' ? NO_TENDER : exactTender(remainingSatang));
  };
  /** กลับไปที่เงินสดและยอดว่าง ปุ่มเหลืองจึงกดซ้ำแล้วไม่รับยอดถัดไปเอง */
  const settle = (isDone: boolean) => {
    if (!isDone) return;
    if (lastTap.current) ignoreRepeatTap(lastTap.current);
    setMethod('cash');
    setAccount(null);
    setTender(NO_TENDER);
  };

  let label = 'ใส่ยอดที่รับ';
  if (isUncertain) label = 'ตรวจอีกครั้ง';
  else if (isPaid) label = 'ปิดบิล';
  else if (next && after) {
    const action = after.remainingSatang === 0 ? 'ปิดบิล' : `รับ ${formatBaht(next.amountSatang)}`;
    label = CONFIRM[method].prefix + action;
  }
  const submit = async ({ nativeEvent }: MouseEvent) => {
    // ปุ่มของหน้าถัดไปขึ้นมาแทนที่ปุ่มนี้
    ignoreRepeatTap(nativeEvent);
    if (isUncertain) return settle(await checkout.checkAgain());
    if (isPaid) return settle(await checkout.close());
    const isDone = await checkout.receive(method, tender.satang);
    if (!isDone && method === 'promptpay') setIsQrHidden(true);
    settle(isDone);
  };

  return (
    <section
      className={styles.payment}
      aria-label="รับเงิน"
      // รวมการแตะซ้ำระหว่างรอบันทึก การกดด้วยแป้นพิมพ์ได้ detail เป็น 0
      onClickCapture={({ nativeEvent }) => {
        lastTap.current = nativeEvent.detail > 0 ? nativeEvent : null;
      }}
    >
      <div className={styles.summary}>
        <h2>รายการในบิล</h2>
        <ul>
          {lines.map((line, index) => (
            <li key={line.id}>
              <span>
                {line.name}
                <small>
                  {[
                    modifierNames(line),
                    line.sellBy === 'weight'
                      ? `${formatQuantity(line.qtyMilli)} ${line.unitName}`
                      : `× ${line.qtyMilli / 1000}`,
                  ]
                    .filter(Boolean)
                    .join(' ')}
                </small>
              </span>
              <span>
                {bill?.lines[index]
                  ? formatBaht(bill.lines[index].grossSatang - bill.lines[index].lineDiscountSatang)
                  : '–'}
              </span>
            </li>
          ))}
        </ul>
        {bill && bill.billDiscountSatang > 0 && (
          <p className={sale.discountRow}>
            <span>ส่วนลดทั้งบิล</span>
            <span>−{formatBaht(bill.billDiscountSatang)}</span>
          </p>
        )}
      </div>
      <div className={styles.panel}>
        <div className={styles.scroll}>
          <div>
            <Button size="small" disabled={isLocked || payments.length > 0} onClick={onBack}>
              <Icon name="back" />
              กลับไปที่บิล
            </Button>
          </div>
          <div className={styles.due}>
            <h1>{payments.length > 0 ? 'ยอดที่เหลือ' : 'ยอดที่ต้องรับ'}</h1>
            <output aria-label="ยอดที่ต้องรับ">
              {bill ? formatBaht(Math.max(0, remainingSatang)) : '–'}
            </output>
          </div>
          {payments.length > 0 && (
            <div className={styles.received}>
              <ul aria-label="ยอดที่รับแล้ว">
                {payments.map((payment) => (
                  <li key={payment.paidAt + payment.amountSatang}>
                    <span>รับ{METHOD_NAMES[payment.method]}แล้ว</span>
                    <strong>{formatBaht(payment.amountSatang)}</strong>
                    <IconButton
                      icon="bin"
                      label={`ลบ${METHOD_NAMES[payment.method]} ${formatBaht(payment.amountSatang)}`}
                      variant="plain"
                      size="small"
                      tone="bad"
                      disabled={isLocked}
                      onClick={() => setRemoving(payment)}
                    />
                  </li>
                ))}
              </ul>
              <p>ถ้าจะแก้บิล ลบยอดที่รับไว้ก่อน</p>
            </div>
          )}
          {!bill && (
            <Notice tone="error">คิดเงินไม่ได้ เพราะเครื่องไม่มีข้อมูลที่ใช้คิดบิลนี้ ต่อเน็ตเพื่อรับข้อมูลร้านล่าสุด</Notice>
          )}
          {bill && remainingSatang < 0 && (
            <Notice tone="error">ยอดที่รับไว้มากกว่ายอดบิล ลบยอดที่รับแล้วใส่ใหม่ให้ตรง</Notice>
          )}
          {bill && remainingSatang > 0 && (
            <fieldset className={styles.entry} disabled={isLocked}>
              <legend className={sale.srOnly}>ใส่ยอดที่รับ</legend>
              <div className={styles.methods}>
                <ChoiceGroup
                  label="วิธีรับเงิน"
                  hideLabel
                  options={METHODS.filter(
                    ({ value }) => value !== 'promptpay' || canUsePromptpay || account,
                  )}
                  value={method}
                  onChange={choose}
                />
              </div>
              {account ? (
                // ไม่รู้ผลการปิดบิล ลูกค้าต้องไม่สแกนจ่ายซ้ำ
                next &&
                !isUncertain &&
                (isQrHidden ? (
                  <Notice>ซ่อน QR ไว้เพื่อไม่ให้ลูกค้าจ่ายซ้ำ ถ้าเงินยังไม่เข้า แตะ “พร้อมเพย์” เพื่อแสดงอีกครั้ง</Notice>
                ) : (
                  <PromptpayQr
                    account={account}
                    amountSatang={next.amountSatang}
                    isOffline={isOffline}
                  />
                ))
              ) : (
                <>
                  <div className={styles.tender}>
                    <div>
                      <span>{method === 'cash' ? 'รับมา' : METHOD_NAMES[method]}</span>
                      <output aria-label="รับมา">{formatBaht(tender.satang)}</output>
                    </div>
                    <div>
                      <span>
                        {method !== 'cash' || (after && after.remainingSatang > 0)
                          ? 'ยังขาด'
                          : 'เงินทอน'}
                      </span>
                      <output aria-label="ผลต่าง">
                        {after ? formatBaht(after.remainingSatang || after.changeSatang) : '–'}
                      </output>
                    </div>
                  </div>
                  <div className={styles.quick}>
                    <Button size="small" onClick={() => setTender(exactTender(remainingSatang))}>
                      {method === 'cash' ? 'พอดี' : 'เต็มจำนวน'}
                    </Button>
                    {method === 'cash' &&
                      CASH_BAHT.map((baht) => (
                        <Button
                          key={baht}
                          size="small"
                          onClick={() => setTender((now) => addCash(now, baht))}
                        >
                          {baht.toLocaleString('en-US')}
                        </Button>
                      ))}
                  </div>
                  <Keypad onKey={(key) => setTender((now) => typeBaht(now, key))} />
                </>
              )}
            </fieldset>
          )}
        </div>
        <footer className={styles.foot}>
          {warning}
          {scanRejected && <Notice>กำลังรับเงินอยู่ สินค้าที่สแกนไม่ได้ใส่บิล กลับไปแก้บิลก่อน</Notice>}
          {CONFIRM[method].advice && next && <Notice>{CONFIRM[method].advice}</Notice>}
          {bill && tender.satang > 0 && remainingSatang > 0 && !next && (
            <Notice tone="error">
              {method !== 'cash' && tender.satang > remainingSatang
                ? 'รับเกินยอดที่เหลือไม่ได้ เงินทอนมีเฉพาะเงินสด'
                : 'แบ่งรับได้ไม่เกิน 10 ครั้ง ครั้งนี้ต้องรับให้ครบ'}
            </Notice>
          )}
          {error && <Notice tone="error">{error}</Notice>}
          <Button
            variant="next"
            disabled={isBusy || (!isUncertain && !isPaid && !next)}
            onClick={submit}
          >
            {label}
          </Button>
        </footer>
      </div>
      {removing && (
        <Dialog title="ลบยอดที่รับไว้" guardBehind onClose={() => setRemoving(null)}>
          <p>
            คืน{METHOD_NAMES[removing.method]} {formatBaht(removing.amountSatang)} บาทให้ลูกค้าก่อน
            แล้วจึงลบ ระบบไม่ได้คืนเงินให้เอง
          </p>
          <Button
            variant="danger"
            onClick={async () => {
              const isRemoved = await checkout.remove(removing);
              setRemoving(null);
              settle(isRemoved);
            }}
          >
            คืนเงินแล้ว ลบยอดนี้
          </Button>
          <Button onClick={() => setRemoving(null)}>ไม่ลบ</Button>
        </Dialog>
      )}
    </section>
  );
}

type PromptpayQrProps = { account: Promptpay; amountSatang: number; isOffline: boolean };

function PromptpayQr({ account, amountSatang, isOffline }: PromptpayQrProps) {
  const figure = useRef<HTMLElement>(null);
  // จอเตี้ยหรือมียอดที่รับแล้วหลายแถว ภาพอาจอยู่ใต้ขอบล่าง
  useEffect(() => {
    figure.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  return (
    <figure ref={figure} className={styles.promptpay}>
      <QrCode
        text={promptpayPayload(account.id, amountSatang)}
        label={`QR พร้อมเพย์ ยอด ${formatBaht(amountSatang)} บาท`}
      />
      <figcaption>
        <strong>{formatBaht(amountSatang)} บาท</strong>
        <span>{account.accountName}</span>
      </figcaption>
      {isOffline && <Notice icon="cloud">เครื่องนี้ไม่มีเน็ต QR ยังใช้ได้ ดูเงินเข้าจากมือถือที่มีเน็ต</Notice>}
    </figure>
  );
}
