import {
  REFUND_CLOCK_SLACK_MS,
  REFUND_METHOD_NAMES,
  type RefundQuantity,
  type ServerBill,
} from '@pos/core';
import { useEffect, useRef, useState } from 'react';
import type { AskOwner } from '../selling/index.ts';
import {
  type BillDetail,
  type DeviceDatabase,
  isClockSlow,
  LocalError,
  type LocalErrorCode,
  type LocalRefund,
  lookUpBill,
  type RefundRequest,
  readBill,
  readRefund,
  recordRefund,
} from '../sync/index.ts';
import { refundTotal } from './refund-draft.ts';

const NOT_REFUNDED = 'ยังไม่ได้คืนเงิน อย่าเพิ่งจ่ายเงินให้ลูกค้า';
const UNCERTAIN = 'ยังไม่แน่ใจว่าบันทึกการคืนเงินแล้วหรือยัง อย่าเพิ่งจ่ายเงินให้ลูกค้า กดตรวจอีกครั้ง';

const CHANGED = `${NOT_REFUNDED} บางรายการเพิ่งถูกคืนไปแล้ว ตรวจรายการและยอดที่เหลือก่อนกดอีกครั้ง`;
const NOT_CHECKED = {
  missing: `${NOT_REFUNDED} เซิร์ฟเวอร์ไม่มีบิลนี้แล้ว ค้นเลขบิลใหม่อีกครั้ง`,
  failed: `${NOT_REFUNDED} บิลนี้ไม่อยู่ในเครื่อง ต้องต่อเน็ตเพื่อดูยอดล่าสุดก่อนคืน ลองอีกครั้ง`,
};
const SLOW_CLOCK = `${NOT_REFUNDED} นาฬิกาของเครื่องนี้ช้ากว่าเวลาจริง ตั้งเวลาเครื่องให้ถูกแล้วลองอีกครั้ง`;

const codeOf = (error: unknown): LocalErrorCode =>
  error instanceof LocalError ? error.code : 'storage_failed';

function errorText(code: LocalErrorCode): string {
  switch (code) {
    case 'amount_changed':
      return `${NOT_REFUNDED} รายการที่คืนได้เปลี่ยนไป ตรวจยอดแล้วขอ PIN เจ้าของอีกครั้ง`;
    case 'no_shift':
      return `${NOT_REFUNDED} กะปิดไปแล้ว เปิดกะใหม่ก่อน`;
    case 'storage_full':
      return `${NOT_REFUNDED} พื้นที่ในเครื่องเต็ม ลบไฟล์ที่ไม่ใช้แล้วลองอีกครั้ง`;
    case 'no_doc_series':
    case 'no_tax_info':
      return `${NOT_REFUNDED} เครื่องนี้ยังไม่ได้รับข้อมูลร้านที่ต้องใช้ ต่อเน็ตสักครู่แล้วลองอีกครั้ง`;
    case 'invalid_data':
      return `${NOT_REFUNDED} อ่านบิลหรือใบคืนเงินบางใบในเครื่องไม่ได้ อย่าลบแอปหรือล้างข้อมูล ติดต่อผู้ดูแลระบบ`;
    case 'device_replaced':
    case 'not_enrolled':
      return `${NOT_REFUNDED} เครื่องนี้ถูกเปลี่ยนการจับคู่แล้ว โหลดหน้านี้ใหม่`;
    default:
      return `${NOT_REFUNDED} บันทึกลงเครื่องไม่สำเร็จ ลองอีกครั้ง`;
  }
}

/** `uncertain` คือไม่รู้ว่าบันทึกแล้วหรือยัง ต้องตรวจด้วยคำขอเดิมก่อนทำอย่างอื่น */
type Outcome =
  | { name: 'saved'; refund: LocalRefund }
  | { name: 'failed'; code: LocalErrorCode }
  | { name: 'uncertain' };

/** เบราว์เซอร์อาจบอกว่าล้มทั้งที่บันทึกแล้ว จึงดูในเครื่องก่อนบอกว่ายังไม่ได้คืน */
async function recordOrFind(database: DeviceDatabase, request: RefundRequest): Promise<Outcome> {
  try {
    return { name: 'saved', refund: await recordRefund(database, request) };
  } catch (error) {
    const code = codeOf(error);
    try {
      const refund = await readRefund(database, request.opId);
      return refund ? { name: 'saved', refund } : { name: 'failed', code };
    } catch {
      return { name: 'uncertain' };
    }
  }
}

/** สิ่งที่คนขายเลือกในหน้าคืนเงิน */
export type RefundChoice = Pick<
  RefundRequest,
  'orderId' | 'shiftId' | 'method' | 'reason' | 'restock' | 'totalSatang'
> & {
  /** บิลที่คนขายเห็นอยู่ */
  bill: BillDetail;
  lines: readonly RefundQuantity[];
};

type RefundOptions = {
  database: DeviceDatabase;
  sellerId: string;
  askOwner: AskOwner;
  onSaved: (refund: LocalRefund) => void;
  onTabReplaced: () => void;
  /** ได้บิลล่าสุดจากเซิร์ฟเวอร์ก่อนคืน */
  onServerBill: (bill: ServerBill) => void;
};

export type RefundState = {
  isBusy: boolean;
  /** กำลังถามเซิร์ฟเวอร์ */
  isChecking: boolean;
  isUncertain: boolean;
  error: string | null;
  submit: (choice: RefundChoice) => void;
  checkAgain: () => void;
  clearError: () => void;
};

/** ขอ PIN เจ้าของทุกครั้งแล้วบันทึก ทำทีละอย่าง การแตะซ้ำจึงได้ใบคืนใบเดียว */
export function useRefund(options: RefundOptions): RefundState {
  const { database, sellerId, askOwner, onSaved, onTabReplaced, onServerBill } = options;
  const [isBusy, setIsBusy] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState<RefundRequest | null>(null);
  const working = useRef(false);
  const asking = useRef<AbortController | null>(null);
  // ออกจากหน้านี้แล้วถือว่าไม่ได้อนุมัติ
  useEffect(() => () => asking.current?.abort(), []);

  const once = async (work: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setIsBusy(true);
    setError(null);
    try {
      await work();
    } finally {
      working.current = false;
      setIsBusy(false);
    }
  };

  const save = async (request: RefundRequest) => {
    const outcome = await recordOrFind(database, request);
    setUncertain(outcome.name === 'uncertain' ? request : null);
    if (outcome.name === 'saved') return onSaved(outcome.refund);
    if (outcome.name === 'uncertain') return setError(UNCERTAIN);
    if (outcome.code === 'tab_replaced') return onTabReplaced();
    setError(errorText(outcome.code));
  };

  /** อีกเครื่องอาจเพิ่งคืนไป จึงถามก่อนขอ PIN ทุกครั้ง คืน `undefined` เมื่อต้องหยุด */
  const checkLatest = async (
    { bill, orderId, lines, totalSatang }: RefundChoice,
    signal: AbortSignal,
  ): Promise<ServerBill | null | undefined> => {
    setIsChecking(true);
    try {
      const lookup = await lookUpBill(bill.documentNo);
      if (signal.aborted) return undefined;
      const isFound = lookup.name === 'found' && lookup.bill.orderId === orderId;
      if (!isFound && bill.opId === null) {
        setError(NOT_CHECKED[lookup.name === 'failed' ? 'failed' : 'missing']);
        return undefined;
      }
      // เวลาขายอาจผิดเองเพราะนาฬิกาเคยเร็ว จึงหยุดเฉพาะเมื่อนาฬิกาตอนนี้ช้าจริง
      const serverTime = lookup.name === 'found' ? lookup.bill.serverTime : null;
      const isBeforeSale = Date.now() < Date.parse(bill.soldAt) - REFUND_CLOCK_SLACK_MS;
      if (isBeforeSale && (await isClockSlow(database, serverTime))) {
        setError(SLOW_CLOCK);
        return undefined;
      }
      if (isFound) onServerBill(lookup.bill);
      // ถามไม่ได้ก็ยังใช้สิ่งที่เคยรู้ของบิลในเครื่อง
      const server = isFound ? lookup.bill : bill.server;
      const latest = await readBill(database, orderId, server);
      if (signal.aborted) return undefined;
      if (latest?.isTaxInvoice === false && refundTotal(latest, lines) === totalSatang)
        return server;
      setError(CHANGED);
    } catch (cause) {
      setError(errorText(codeOf(cause)));
    } finally {
      setIsChecking(false);
    }
    return undefined;
  };

  const submit = (options: RefundChoice) =>
    once(async () => {
      if (uncertain) return;
      const { bill, ...choice } = options;
      const controller = new AbortController();
      asking.current = controller;
      const server = await checkLatest(options, controller.signal);
      if (server === undefined) return;
      const approval = await askOwner({
        title: `${REFUND_METHOD_NAMES[choice.method]} บิล ${bill.documentNo}`,
        amountSatang: choice.totalSatang,
        touchOnly: true,
        signal: controller.signal,
      });
      if (!approval || controller.signal.aborted) return;
      await save({
        ...choice,
        server,
        opId: crypto.randomUUID(),
        refundId: crypto.randomUUID(),
        documentId: crypto.randomUUID(),
        staffId: sellerId,
        approvedBy: approval.approvedBy,
        refundedAt: new Date().toISOString(),
      });
    });

  return {
    isBusy,
    isChecking,
    isUncertain: uncertain !== null,
    error,
    submit,
    checkAgain: () => once(async () => (uncertain ? save(uncertain) : undefined)),
    clearError: () => setError(null),
  };
}
