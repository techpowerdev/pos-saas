import { randomUUID } from 'node:crypto';
import {
  type CashMove,
  calculateRefund,
  type OrderCreate,
  type RefundCreate,
  type RefundLine,
  type RefundQuantity,
  type ShiftClose,
} from '@pos/core';
import { newCashMove } from '../../apps/web/src/sync/cash-move.ts';
import { newShiftClose } from '../../apps/web/src/sync/shift-close.ts';
import { bangkokDate, now, type Send, seriesOf, type Till } from './till.ts';

/** งานที่แอปสร้างจริง เงินทอนตั้งต้นของทุกกะคือ 1,000 บาท */
export function closing(
  till: Till,
  values: Partial<ShiftClose> = {},
  shiftId = till.shiftId,
): Send {
  const countedSatang = values.countedSatang ?? 100_000;
  const expectedSatang = values.expectedSatang ?? 100_000;
  const { countTimes = 1, firstCountedSatang = countedSatang } = values;
  const operation = newShiftClose(
    {
      opId: randomUUID(),
      shiftId,
      closedBy: values.closedBy ?? till.staffId,
      closedAt: values.closedAt ?? now(),
      countedSatang,
      expectedSatang,
      reason: values.reason ?? null,
    },
    {
      countTimes,
      firstCountedSatang,
      firstExpectedSatang: expectedSatang,
    },
  );
  return { ...operation, seq: till.nextSeq() };
}
/** เงินออก 200 บาทเพื่อซื้อของ ถ้าไม่บอกเป็นอย่างอื่น */
export function moving(till: Till, values: Partial<CashMove> & { occurredAt?: string } = {}): Send {
  const { afterCount = false, occurredAt = now(), ...rest } = values;
  const request = {
    opId: randomUUID(),
    movementId: randomUUID(),
    occurredAt,
    shiftId: till.shiftId,
    staffId: till.staffId,
    kind: 'pay_out' as const,
    amountSatang: 20_000,
    reason: 'purchase' as const,
    note: null,
    ...rest,
  };
  return { ...newCashMove(request, afterCount), seq: till.nextSeq() };
}
export type Sale = Send & { payload: OrderCreate };
export type RefundSend = Send & { payload: RefundCreate };
const refundSeries = new Map<string, string>();

/** ใบคืนที่เครื่องคิดเองจากสิ่งที่รู้ `known` คือรายการที่เครื่องรู้ว่าคืนไปแล้ว */
export function refunding(
  till: Till,
  { entityId: orderId, payload: order }: Sale,
  request: RefundQuantity[],
  { known = [], ...change }: Partial<RefundCreate> & { known?: RefundLine[] } = {},
): RefundSend {
  const { kind, totalSatang, lines } = calculateRefund(order, known, request);
  const at = change.refundedAt ?? now();
  const seq = till.nextSeq();
  const knownOf = (lineNo: number, field: 'qtyMilli' | 'netSatang') =>
    known.reduce((total, line) => total + (line.lineNo === lineNo ? line[field] : 0), 0);
  return {
    opId: randomUUID(),
    seq,
    type: 'refund.create',
    entityId: randomUUID(),
    occurredAt: at,
    payload: {
      orderId,
      shiftId: till.shiftId,
      kind,
      reason: 'changed_mind',
      method: 'cash',
      staffId: till.staffId,
      approvedBy: till.staffId,
      refundedAt: at,
      businessDate: bangkokDate(at),
      totalSatang,
      lines: lines.map((line) => ({
        ...line,
        restock: true,
        refundedQtyMilli: knownOf(line.lineNo, 'qtyMilli'),
        refundedSatang: knownOf(line.lineNo, 'netSatang'),
      })),
      document: {
        id: randomUUID(),
        seriesId: refundSeries.get(till.deviceId) ?? '',
        docNo: seq,
        taxProfileId: till.taxProfileId,
        issuedAt: at,
      },
      ...change,
    },
  };
}
/** เครื่องที่ออกใบคืนเงินได้ */
export const ready = async (till: Till) => {
  refundSeries.set(till.deviceId, await seriesOf(till.deviceId, 'refund_slip'));
  return till;
};
export const wholeBill = ({ payload }: Sale): RefundQuantity[] =>
  payload.lines.map(({ qtyMilli }, index) => ({ lineNo: index + 1, qtyMilli }));
export const one: RefundQuantity = { lineNo: 1, qtyMilli: 1000 };
