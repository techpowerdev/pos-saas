import {
  formatDocumentNo,
  type OrderCreate,
  orderCreateSchema,
  type RefundLine,
  refundCreateSchema,
} from '@pos/core';
import type { DeviceDatabase, Operation } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';
import { findBill, type LocalRefund, refundsAfter, refundsOfBill, sumRefunded } from './refund.ts';
import { nameOf } from './shift.ts';

/** คืนไปแล้วแค่ไหน */
export type RefundState = 'none' | 'partial' | 'full';

/** บิลหนึ่งใบในรายการ */
export type LocalBill = Pick<OrderCreate, 'soldAt' | 'totalSatang' | 'payments'> & {
  orderId: string;
  /** เช่น `R01A-000593` */
  documentNo: string;
  refundState: RefundState;
  /** บิลหรือใบคืนของบิลยังไม่ส่งขึ้นเซิร์ฟเวอร์ */
  isPending: boolean;
};

export type BillPage = {
  /** เรียงจากใหม่สุด */
  bills: LocalBill[];
  hasMore: boolean;
  /** จำนวนบิลในหน้านี้ที่แอปรุ่นนี้อ่านไม่ได้ */
  unreadable: number;
};

export type BillDetail = LocalBill & {
  /** รหัสงานในเครื่อง ใช้เปิดใบเสร็จ */
  opId: string;
  order: OrderCreate;
  /** `null` เมื่อไม่มีชื่อในเครื่องแล้ว */
  sellerName: string | null;
  /** เรียงจากเก่าสุด */
  refunds: LocalRefund[];
  /** รวมทุกใบคืนต่อรายการ */
  refunded: RefundLine[];
};

function refundStateOf(order: OrderCreate, refunded: readonly RefundLine[]): RefundState {
  if (refunded.length === 0) return 'none';
  const isFull = order.lines.every(
    ({ qtyMilli }, index) =>
      refunded.find(({ lineNo }) => lineNo === index + 1)?.qtyMilli === qtyMilli,
  );
  return isFull ? 'full' : 'partial';
}

type ReadableBill = { operation: Operation; order: OrderCreate; documentNo: string };

function readableBill(operation: Operation): ReadableBill | null {
  const { payload, document } = operation;
  const order = orderCreateSchema.safeParse(payload).data;
  if (!order || !document) return null;
  return { operation, order, documentNo: formatDocumentNo(document.prefix, document.docNo) };
}

function summarize(
  { operation, order, documentNo }: ReadableBill,
  refunds: readonly Pick<LocalRefund, 'lines' | 'isPending'>[],
): LocalBill {
  const { soldAt, totalSatang, payments } = order;
  return {
    ...{ soldAt, totalSatang, payments, documentNo },
    orderId: operation.entityId,
    refundState: refundStateOf(order, sumRefunded(refunds)),
    isPending: operation.pendingSeq !== undefined || refunds.some(({ isPending }) => isPending),
  };
}

/** ค้นได้ทั้งเลขเต็ม เช่น `R01A-000593` และเฉพาะตัวเลขท้าย เช่น `593` */
function matches({ document }: Operation, search: string): boolean {
  if (!document) return false;
  if (/^\d+$/.test(search)) return document.docNo === Number(search);
  return formatDocumentNo(document.prefix, document.docNo) === search.toUpperCase();
}

/** บิลที่ขายจากเครื่องนี้และยังอยู่ในเครื่อง ใช้ได้ตอนไม่มีเน็ต `search` ว่างคือทุกใบ */
export function readBills(
  database: DeviceDatabase,
  { limit, search }: { limit: number; search: string },
): Promise<BillPage> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, database.operations, async () => {
      await database.requireDevice();
      const found = await database.operations
        .orderBy('seq')
        .reverse()
        .filter(
          (operation) =>
            operation.type === 'order.create' && (search === '' || matches(operation, search)),
        )
        // เลขไม่ซ้ำในเครื่อง เจอแล้วจึงไม่ต้องอ่านบิลเก่ากว่านั้น
        .limit(search === '' ? limit + 1 : 1)
        .toArray();
      const shown = found.slice(0, limit);
      const readable = shown.flatMap((operation) => readableBill(operation) ?? []);
      const oldest = shown.at(-1);
      const refunds = new Map<string, Pick<LocalRefund, 'lines' | 'isPending'>[]>();
      for (const { payload, pendingSeq } of oldest
        ? await refundsAfter(database, oldest.seq)
        : []) {
        // ใบที่อ่านไม่ได้หยุดไว้ที่หน้ารายละเอียด ซึ่งเป็นที่ที่คืนเงินได้
        const refund = refundCreateSchema.safeParse(payload).data;
        if (!refund) continue;
        const { orderId, lines } = refund;
        const isPending = pendingSeq !== undefined;
        refunds.set(orderId, [...(refunds.get(orderId) ?? []), { lines, isPending }]);
      }
      return {
        bills: readable.map((bill) => summarize(bill, refunds.get(bill.operation.entityId) ?? [])),
        hasMore: found.length > limit,
        unreadable: shown.length - readable.length,
      };
    }),
  );
}

/** บิลหนึ่งใบพร้อมใบคืนทุกใบ `null` คือไม่มีบิลนี้ในเครื่องแล้ว */
export function readBill(database: DeviceDatabase, orderId: string): Promise<BillDetail | null> {
  const { state, operations, staff } = database;
  return withLocalErrors(() =>
    database.transaction('r', [state, operations, staff], async () => {
      await database.requireDevice();
      const operation = await findBill(database, orderId);
      if (!operation) return null;
      const bill = readableBill(operation);
      if (!bill) throw new LocalError('invalid_data');
      const refunds = await refundsOfBill(database, operation);
      return {
        ...summarize(bill, refunds),
        opId: operation.opId,
        order: bill.order,
        sellerName: await nameOf(database, bill.order.staffId),
        refunds,
        refunded: sumRefunded(refunds),
      };
    }),
  );
}
