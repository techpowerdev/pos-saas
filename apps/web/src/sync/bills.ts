import {
  formatDocumentNo,
  type OrderCreate,
  orderCreateSchema,
  type RefundLine,
  refundCreateSchema,
  type ServerBill,
  type SoldOrder,
} from '@pos/core';
import type { DeviceDatabase, Operation } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';
import { type BillRefund, findBill, refundsOf, refundsOfBill, sumRefunded } from './refund.ts';
import { nameOf } from './shift.ts';

/** คืนไปแล้วแค่ไหน */
export type RefundState = 'none' | 'partial' | 'full';

/** บิลหนึ่งใบในรายการ */
export type LocalBill = Pick<SoldOrder, 'soldAt' | 'totalSatang' | 'payments'> & {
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
  /** รหัสงานในเครื่อง ใช้เปิดใบเสร็จ `null` คือบิลนี้ไม่อยู่ในเครื่อง */
  opId: string | null;
  order: SoldOrder;
  /** ออกใบกำกับภาษีแล้ว จึงยังคืนในระบบไม่ได้ */
  isTaxInvoice: boolean;
  /** `null` เมื่อไม่มีชื่อในเครื่องแล้ว */
  sellerName: string | null;
  /** เรียงจากเก่าสุด */
  refunds: BillRefund[];
  /** รวมทุกใบคืนต่อรายการ */
  refunded: RefundLine[];
  /** จุดคิดเงินที่ขาย เมื่อเป็นเครื่องอื่น */
  otherRegister: OtherRegister | null;
  /** สิ่งที่เซิร์ฟเวอร์ตอบล่าสุด */
  server: ServerBill | null;
};

export type OtherRegister = {
  name: string;
  /** ขาดการติดต่อนานจนอาจมีใบคืนที่ยังไม่ส่ง */
  isSilent: boolean;
  /** `null` คือไม่เคยติดต่อ */
  lastSeenAt: string | null;
};

/** เครื่องที่เปิดอยู่ติดต่อเซิร์ฟเวอร์ถี่กว่านี้มาก */
const SILENT_MS = 15 * 60 * 1000;

function otherRegisterOf(server: ServerBill | null, deviceId: string): OtherRegister | null {
  if (!server || server.soldBy.deviceId === deviceId) return null;
  const { registerName: name, lastSeenAt } = server.soldBy;
  const silentMs = Date.parse(server.serverTime) - Date.parse(lastSeenAt ?? '');
  return { name, lastSeenAt, isSilent: !(silentMs <= SILENT_MS) };
}

function refundStateOf(order: SoldOrder, refunded: readonly RefundLine[]): RefundState {
  if (refunded.length === 0) return 'none';
  const isFull = order.lines.every(
    ({ qtyMilli }, index) =>
      refunded.find(({ lineNo }) => lineNo === index + 1)?.qtyMilli === qtyMilli,
  );
  return isFull ? 'full' : 'partial';
}

type SoldBill = { orderId: string; order: SoldOrder; documentNo: string; isPending: boolean };
type ReadableBill = SoldBill & { opId: string; order: OrderCreate };

function readableBill(operation: Operation): ReadableBill | null {
  const { opId, entityId: orderId, payload, document, pendingSeq } = operation;
  const order = orderCreateSchema.safeParse(payload).data;
  if (!order || !document) return null;
  const documentNo = formatDocumentNo(document.prefix, document.docNo);
  return { opId, orderId, order, documentNo, isPending: pendingSeq !== undefined };
}

function summarize(
  { orderId, order, documentNo, isPending: isUnsent }: SoldBill,
  refunds: readonly Pick<BillRefund, 'lines' | 'isPending'>[],
): LocalBill {
  const { soldAt, totalSatang, payments } = order;
  return {
    ...{ orderId, soldAt, totalSatang, payments, documentNo },
    refundState: refundStateOf(order, sumRefunded(order, refunds)),
    isPending: isUnsent || refunds.some(({ isPending }) => isPending),
  };
}

/** ค้นได้ทั้งเลขเต็ม เช่น `R01A-000593` และเฉพาะตัวเลขท้าย เช่น `593` */
async function findByNumber(database: DeviceDatabase, search: string): Promise<Operation[]> {
  const digits = /^(?:.+-)?(\d+)$/.exec(search)?.[1];
  if (!digits) return [];
  const isFull = digits !== search;
  return database.operations
    .where('document.docNo')
    .equals(Number(digits))
    .filter(
      ({ type, document }) =>
        type === 'order.create' &&
        document !== undefined &&
        (!isFull || formatDocumentNo(document.prefix, document.docNo) === search.toUpperCase()),
    )
    .toArray();
}

const newestBills = (database: DeviceDatabase, limit: number): Promise<Operation[]> =>
  database.operations
    .orderBy('seq')
    .reverse()
    .filter(({ type }) => type === 'order.create')
    .limit(limit)
    .toArray();

/** บิลที่ขายจากเครื่องนี้และยังอยู่ในเครื่อง ใช้ได้ตอนไม่มีเน็ต `search` ว่างคือทุกใบ */
export function readBills(
  database: DeviceDatabase,
  { limit, search }: { limit: number; search: string },
): Promise<BillPage> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, database.operations, async () => {
      await database.requireDevice();
      const found =
        search === ''
          ? await newestBills(database, limit + 1)
          : await findByNumber(database, search);
      const shown = found.slice(0, limit);
      const readable = shown.flatMap((operation) => readableBill(operation) ?? []);
      const refunds = new Map<string, Pick<BillRefund, 'lines' | 'isPending'>[]>();
      const orderIds = readable.map(({ orderId }) => orderId);
      for (const { payload, pendingSeq } of await refundsOf(database, orderIds)) {
        // ใบที่อ่านไม่ได้หยุดไว้ที่หน้ารายละเอียด ซึ่งเป็นที่ที่คืนเงินได้
        const refund = refundCreateSchema.safeParse(payload).data;
        if (!refund) continue;
        const { orderId, lines } = refund;
        const isPending = pendingSeq !== undefined;
        refunds.set(orderId, [...(refunds.get(orderId) ?? []), { lines, isPending }]);
      }
      return {
        bills: readable.map((bill) => summarize(bill, refunds.get(bill.orderId) ?? [])),
        hasMore: found.length > limit,
        unreadable: shown.length - readable.length,
      };
    }),
  );
}

/**
 * บิลหนึ่งใบพร้อมใบคืนทุกใบที่รู้ บิลในเครื่องก่อน ไม่มีจึงใช้ที่เซิร์ฟเวอร์ตอบ
 * `null` คือไม่มีทั้งสองที่
 */
export function readBill(
  database: DeviceDatabase,
  orderId: string,
  server: ServerBill | null = null,
): Promise<BillDetail | null> {
  const { state, operations, staff } = database;
  return withLocalErrors(() =>
    database.transaction('r', [state, operations, staff], async () => {
      const { deviceId } = await database.requireDevice();
      const operation = await findBill(database, orderId);
      const local = operation && readableBill(operation);
      if (operation && !local) throw new LocalError('invalid_data');
      const bill = local ?? (server && { ...server, isPending: false });
      if (!bill) return null;
      const refunds = await refundsOfBill(database, orderId, server);
      const { order } = bill;
      return {
        ...summarize(bill, refunds),
        opId: local?.opId ?? null,
        order,
        isTaxInvoice:
          server?.isTaxInvoice === true ||
          (local ? local.order.document.docType !== 'receipt' : false),
        sellerName: local
          ? await nameOf(database, local.order.staffId)
          : (server?.sellerName ?? null),
        refunds,
        refunded: sumRefunded(order, refunds),
        otherRegister: otherRegisterOf(server, deviceId),
        server,
      };
    }),
  );
}
