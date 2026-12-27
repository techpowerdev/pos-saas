import { type Bill, type PaymentAmount, paymentTotals, receivePayment } from '@pos/core';
import { useRef, useState } from 'react';
import {
  type Cart,
  type CartPayment,
  type CartTable,
  type Checkout,
  type ClosedBill,
  closeBill,
  type DeviceDatabase,
  LocalError,
  type LocalErrorCode,
  readClosedBill,
  readPayments,
  recordTime,
  savePayments,
} from '../sync/index.ts';
import { isOverCap, type Seller } from './discount.ts';
import { TIME_CHANGED_TEXT } from './time-text.ts';
import { replaceCart, UncertainError } from './use-saved-cart.ts';

const NOT_CLOSED = 'ยังไม่ได้ปิดบิล อย่าเพิ่งให้ลูกค้าไปและอย่ารับเงินซ้ำ';
const UNCERTAIN = 'ยังไม่แน่ใจว่าปิดบิลแล้วหรือยัง อย่าเพิ่งให้ลูกค้าไปและอย่ารับเงินซ้ำ กดตรวจอีกครั้ง';

const codeOf = (error: unknown): LocalErrorCode =>
  error instanceof LocalError ? error.code : 'storage_failed';

function closeErrorText(code: LocalErrorCode): string {
  switch (code) {
    case 'storage_full':
      return `${NOT_CLOSED} พื้นที่ในเครื่องเต็ม ลบไฟล์ที่ไม่ใช้แล้วกดปิดบิลอีกครั้ง`;
    case 'no_tax_info':
      return `${NOT_CLOSED} เครื่องไม่มีข้อมูลภาษีของวันนี้ ต่อเน็ตเพื่อรับข้อมูลร้านแล้วกดปิดบิลอีกครั้ง`;
    case 'invalid_data':
    case 'amount_changed':
      return `${NOT_CLOSED} บิลนี้มีข้อมูลที่บันทึกไม่ได้ กลับไปตรวจรายการในบิล`;
    case 'ticket_changed':
      return `${NOT_CLOSED} รายการของโต๊ะเปลี่ยนไปจากที่จอแสดง กลับไปที่โต๊ะแล้วกดคิดเงินใหม่`;
    case 'device_replaced':
    case 'not_enrolled':
      return `${NOT_CLOSED} เครื่องนี้ถูกเปลี่ยนการจับคู่แล้ว โหลดหน้านี้ใหม่`;
    default:
      return `${NOT_CLOSED} บันทึกลงเครื่องไม่สำเร็จ กดปิดบิลอีกครั้ง`;
  }
}

/** เบราว์เซอร์อาจบอกว่าล้มทั้งที่บันทึกแล้ว จึงดูในเครื่องก่อนบอกว่ายังไม่ได้ปิด */
async function closeOrFind(database: DeviceDatabase, request: Checkout): Promise<ClosedBill> {
  const find = () => readClosedBill(database, request);
  try {
    return await closeBill(database, request);
  } catch (error) {
    if (codeOf(error) === 'tab_replaced') throw error;
    const closed = await find().catch(() => {
      throw new UncertainError(codeOf(error), async () => (await find()) !== null);
    });
    if (!closed) throw error;
    return closed;
  }
}

/** ยอดในเครื่องคือชุดนี้แล้ว อ่านไม่ได้ถือว่าไม่ใช่ เพราะบันทึกซ้ำทั้งชุดได้โดยยอดไม่เพิ่ม */
async function hasSavedPayments(
  database: DeviceDatabase,
  expected: readonly CartPayment[],
): Promise<boolean> {
  const saved = await readPayments(database).catch(() => null);
  return (
    saved?.length === expected.length &&
    expected.every(({ method, amountSatang, paidAt }, index) => {
      const item = saved[index];
      return (
        item?.method === method && item.amountSatang === amountSatang && item.paidAt === paidAt
      );
    })
  );
}

type CheckoutOptions = {
  database: DeviceDatabase;
  cart: Cart;
  /** `null` คือบิลหน้าร้าน */
  table: CartTable | null;
  /** `null` คือคิดเงินไม่ได้ */
  bill: Bill | null;
  seller: Seller;
  savedPayments: readonly CartPayment[];
  /** ได้บิลที่เจ้าของอนุมัติแล้ว หรือบิลเดิมถ้าไม่ต้องขอ `null` คือไม่อนุมัติ */
  approve: (cart: Cart) => Promise<Cart | null>;
  onClosed: (closed: ClosedBill) => void;
  onTabReplaced: () => void;
};

export type CheckoutState = {
  payments: readonly CartPayment[];
  isBusy: boolean;
  /** บันทึกแล้วแต่ไม่รู้ผล ทำได้แค่ตรวจอีกครั้ง */
  isUncertain: boolean;
  error: string | null;
  /** รับบางส่วนแล้วเก็บไว้ หรือปิดบิลถ้าครบ `true` คือสำเร็จ */
  receive: (
    method: PaymentAmount['method'],
    offeredSatang: number,
    /** ยอดของคนนี้เมื่อหารเท่ากัน */
    shareSatang?: number,
  ) => Promise<boolean>;
  /** ปิดบิลด้วยยอดที่รับไว้แล้ว ใช้กับบิล 0 บาท */
  close: () => Promise<boolean>;
  remove: (payment: CartPayment) => Promise<boolean>;
  checkAgain: () => Promise<boolean>;
};

/** ยอดที่รับและการปิดบิล ทำทีละอย่าง การแตะซ้ำระหว่างบันทึกจึงไม่มีผล */
export function useCheckout(options: CheckoutOptions): CheckoutState {
  const { database, cart, table, bill, seller, approve, onClosed, onTabReplaced } = options;
  const [payments, setPayments] = useState(options.savedPayments);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState<Checkout | null>(null);
  const working = useRef(false);

  const once = async (work: () => Promise<boolean>): Promise<boolean> => {
    if (working.current) return false;
    working.current = true;
    setIsBusy(true);
    try {
      return await work();
    } finally {
      working.current = false;
      setIsBusy(false);
    }
  };

  const store = async (next: readonly CartPayment[], failed: string): Promise<boolean> => {
    setError(null);
    try {
      await savePayments(database, cart, next);
    } catch (cause) {
      if (codeOf(cause) === 'tab_replaced') {
        onTabReplaced();
        return false;
      }
      // เบราว์เซอร์อาจบอกว่าล้มทั้งที่บันทึกแล้ว
      if (!(await hasSavedPayments(database, next))) {
        setError(failed);
        return false;
      }
    }
    setPayments(next);
    return true;
  };

  const finish = (closed: ClosedBill) => {
    setPayments([]);
    setUncertain(null);
    setError(null);
    onClosed(closed);
    return true;
  };
  const submit = async (request: Checkout): Promise<boolean> => {
    try {
      return finish(await replaceCart(database, () => closeOrFind(database, request)));
    } catch (cause) {
      if (cause instanceof UncertainError) {
        setUncertain(request);
        setError(UNCERTAIN);
        return false;
      }
      const code = codeOf(cause);
      if (code === 'tab_replaced') onTabReplaced();
      setUncertain(null);
      setError(closeErrorText(code));
      return false;
    }
  };
  const closeWith = async (all: readonly CartPayment[], soldAt: string): Promise<boolean> => {
    if (!bill) return false;
    setError(null);
    const approved = await approve(cart);
    if (!approved) return false;
    return submit({
      opId: crypto.randomUUID(),
      orderId: crypto.randomUUID(),
      documentId: crypto.randomUUID(),
      soldAt,
      staffId: seller.id,
      cart: approved,
      ...(table && { table }),
      payments: all,
      totalSatang: bill.totalSatang,
      discountApprovedBy: isOverCap(bill, seller) ? (approved.approval?.approvedBy ?? null) : null,
    });
  };

  /** `null` คือยังไม่ได้ทำอะไร ต้องยืนยันเวลาก่อน */
  const timeNow = (): string | null => {
    const time = recordTime();
    if (!time) setError(`${NOT_CLOSED} ${TIME_CHANGED_TEXT}`);
    return time;
  };

  return {
    payments,
    isBusy,
    isUncertain: uncertain !== null,
    error,
    receive: (method, offeredSatang, shareSatang) =>
      once(async () => {
        if (!bill || uncertain) return false;
        const { totalSatang } = bill;
        const payment = receivePayment({
          ...{ totalSatang, payments, method, offeredSatang, shareSatang },
        });
        if (!payment) return false;
        const paidAt = timeNow();
        if (!paidAt) return false;
        const all = [...payments, { ...payment, paidAt }];
        if (paymentTotals(totalSatang, all).remainingSatang === 0) return closeWith(all, paidAt);
        return store(all, 'ยังไม่ได้บันทึกยอดที่รับ เพราะเก็บลงเครื่องไม่สำเร็จ ลองกดรับอีกครั้ง');
      }),
    close: () =>
      once(async () => {
        const soldAt = uncertain ? null : timeNow();
        return soldAt ? closeWith(payments, soldAt) : false;
      }),
    remove: (payment) =>
      once(async () =>
        uncertain
          ? false
          : store(
              payments.filter((item) => item !== payment),
              'ยังไม่ได้ลบยอดที่รับ เพราะเก็บลงเครื่องไม่สำเร็จ ลองลบอีกครั้ง',
            ),
      ),
    checkAgain: () => once(async () => (uncertain ? submit(uncertain) : false)),
  };
}
