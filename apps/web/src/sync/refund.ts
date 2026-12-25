import {
  businessDate,
  calculateRefund,
  findTaxProfile,
  formatDocumentNo,
  MoneyError,
  orderCreateSchema,
  type PullResponse,
  type RefundCreate,
  type RefundedBill,
  type RefundLine,
  type RefundQuantity,
  refundCreateSchema,
  type ServerBill,
  type SoldOrder,
} from '@pos/core';
import type { DeviceDatabase, IssuedDocument, Operation } from './database.ts';
import { type NamedDocument, recordWithDocument } from './document-number.ts';
import { LocalError, withLocalErrors } from './local-error.ts';
import { nameOf } from './shift.ts';

/** สิ่งที่เจ้าของอนุมัติ รหัสและเวลากำหนดครั้งเดียว สั่งซ้ำแล้วจึงได้ใบคืนใบเดียว */
export type RefundRequest = Pick<
  RefundCreate,
  'orderId' | 'shiftId' | 'staffId' | 'approvedBy' | 'refundedAt' | 'method' | 'reason'
> & {
  opId: string;
  refundId: string;
  documentId: string;
  lines: readonly RefundQuantity[];
  /** ยังไม่ได้ทำหรือขายต่อได้ ใช้กับทุกรายการในใบ */
  restock: boolean;
  /** ยอดที่เจ้าของเห็นตอนใส่ PIN */
  totalSatang: number;
  /** บิลตามที่เซิร์ฟเวอร์เพิ่งตอบ `null` คือถามไม่ได้ ใช้ได้เฉพาะบิลที่อยู่ในเครื่อง */
  server: ServerBill | null;
};

/** ใบคืนเงินที่บันทึกในเครื่องแล้ว */
export type LocalRefund = Pick<
  RefundCreate,
  'orderId' | 'shiftId' | 'kind' | 'method' | 'reason' | 'totalSatang' | 'lines'
> & {
  opId: string;
  refundId: string;
  /** แบบ ISO 8601 */
  at: string;
  /** `null` เมื่อไม่รู้เลข */
  documentNo: string | null;
  /** เลขบิลเดิม `null` เมื่อไม่รู้เลข */
  billNo: string | null;
  /** `null` เมื่อไม่มีชื่อในเครื่องแล้ว */
  byName: string | null;
  approverName: string | null;
  /** ยังไม่ส่งขึ้นเซิร์ฟเวอร์ */
  isPending: boolean;
};

/** ใบที่อ่านไม่ได้ทำให้ยอดที่คืนไปแล้วผิด จึงหยุดแทนการเดา */
export async function describeRefund(
  database: DeviceDatabase,
  { opId, entityId, payload, document, refundedBill, pendingSeq }: Operation,
): Promise<LocalRefund> {
  const { data: refund, error } = refundCreateSchema.safeParse(payload);
  if (!refund) throw new LocalError('invalid_data', { cause: error });
  const { orderId, shiftId, kind, method, reason, totalSatang, lines } = refund;
  return {
    ...{ opId, orderId, shiftId, kind, method, reason, totalSatang, lines },
    refundId: entityId,
    at: refund.refundedAt,
    documentNo: document ? formatDocumentNo(document.prefix, document.docNo) : null,
    billNo: refundedBill?.documentNo ?? null,
    byName: await nameOf(database, refund.staffId),
    approverName: await nameOf(database, refund.approvedBy),
    isPending: pendingSeq !== undefined,
  };
}

/** ใบคืนในเครื่องของบิลเหล่านี้ เรียงตามลำดับงาน */
export async function refundsOf(
  database: DeviceDatabase,
  orderIds: readonly string[],
): Promise<Operation[]> {
  const found = await database.operations
    .where('payload.orderId')
    .anyOf(orderIds)
    .filter(({ type }) => type === 'refund.create')
    .toArray();
  return found.sort((a, b) => a.seq - b.seq);
}

/** ใบคืนหนึ่งใบของบิล จากเครื่องไหนก็ได้ */
export type BillRefund = Pick<
  LocalRefund,
  | 'refundId'
  | 'at'
  | 'documentNo'
  | 'byName'
  | 'approverName'
  | 'method'
  | 'reason'
  | 'totalSatang'
  | 'isPending'
> & {
  /** รหัสงานในเครื่อง ใช้เปิดใบคืน `null` คือใบของเครื่องอื่นหรือที่ล้างจากเครื่องแล้ว */
  opId: string | null;
  lines: readonly RefundLine[];
};

/**
 * ใบคืนทุกใบที่เครื่องนี้รู้ เรียงจากเก่าสุด
 * ใบของเครื่องนี้ที่เซิร์ฟเวอร์ยังไม่รับก็นับด้วย เพราะจ่ายเงินไปแล้ว
 */
export async function refundsOfBill(
  database: DeviceDatabase,
  orderId: string,
  server: ServerBill | null,
): Promise<BillRefund[]> {
  const refunds: BillRefund[] = [];
  for (const operation of await refundsOf(database, [orderId])) {
    refunds.push(await describeRefund(database, operation));
  }
  const known = new Set(refunds.map(({ refundId }) => refundId));
  for (const { id, refundedAt, staffName, ...refund } of server?.refunds ?? []) {
    if (known.has(id)) continue;
    const source = { opId: null, refundId: id, at: refundedAt, byName: staffName };
    refunds.push({ ...refund, ...source, isPending: false });
  }
  return refunds.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/**
 * จำนวนและเงินที่คืนไปแล้ว รวมต่อรายการ
 * สองเครื่องที่คืนชิ้นเดียวกันโดยไม่รู้กันทำให้รวมเกินบิล ถือว่ารายการนั้นคืนครบ รายการอื่นจึงยังคืนได้
 */
export function sumRefunded(
  { lines: sold }: Pick<SoldOrder, 'lines'>,
  refunds: readonly { lines: readonly RefundLine[] }[],
): RefundLine[] {
  const totals = new Map<number, RefundLine>();
  for (const { lineNo, qtyMilli, netSatang } of refunds.flatMap(({ lines }) => lines)) {
    const before = totals.get(lineNo) ?? { lineNo, qtyMilli: 0, netSatang: 0 };
    totals.set(lineNo, {
      lineNo,
      qtyMilli: before.qtyMilli + qtyMilli,
      netSatang: before.netSatang + netSatang,
    });
  }
  return [...totals.values()].map((total) => {
    const line = sold[total.lineNo - 1];
    if (!line || total.qtyMilli < line.qtyMilli) return total;
    return { ...total, qtyMilli: line.qtyMilli, netSatang: line.netSatang };
  });
}

export const findBill = (database: DeviceDatabase, orderId: string) =>
  database.operations
    .where('entityId')
    .equals(orderId)
    .filter(({ type }) => type === 'order.create')
    .first();

type SoldBill = { order: SoldOrder; documentNo: string };

/** บิลในเครื่องก่อน ไม่มีจึงใช้ที่เซิร์ฟเวอร์ตอบ */
async function readSoldBill(
  database: DeviceDatabase,
  { orderId, server }: RefundRequest,
): Promise<SoldBill> {
  // ยังไม่รู้ว่าคืนบิลที่ออกเป็นใบกำกับภาษีต้องใช้เอกสารใด (spec D3)
  if (server && (server.orderId !== orderId || server.isTaxInvoice)) {
    throw new LocalError('invalid_data');
  }
  const operation = await findBill(database, orderId);
  if (!operation) {
    if (!server) throw new LocalError('invalid_data');
    return server;
  }
  const { data: order, error } = orderCreateSchema.safeParse(operation.payload);
  if (!operation.document || order?.document.docType !== 'receipt') {
    throw new LocalError('invalid_data', { cause: error });
  }
  const { prefix, docNo } = operation.document;
  return { order, documentNo: formatDocumentNo(prefix, docNo) };
}

type RefundFacts = {
  order: SoldOrder;
  refunded: readonly RefundLine[];
  taxProfileId: string;
  shopName: string;
  businessDate: string;
  document: IssuedDocument;
};

/** เนื้อหาของงาน `refund.create` คิดยอดใหม่จากบิล แล้วต้องเท่ากับยอดที่เจ้าของอนุมัติ */
function buildRefund(request: RefundRequest, facts: RefundFacts): RefundCreate & NamedDocument {
  const { order, refunded, document } = facts;
  const refund = calculateRefund(order, refunded, request.lines);
  if (refund.totalSatang !== request.totalSatang) throw new LocalError('amount_changed');
  const { orderId, shiftId, staffId, approvedBy, refundedAt, method, reason } = request;
  return {
    ...{ orderId, shiftId, staffId, approvedBy, refundedAt, method, reason },
    kind: refund.kind,
    businessDate: facts.businessDate,
    totalSatang: refund.totalSatang,
    lines: refund.lines.map((line) => {
      const before = refunded.find(({ lineNo }) => lineNo === line.lineNo);
      return {
        ...line,
        restock: request.restock,
        refundedQtyMilli: before?.qtyMilli ?? 0,
        refundedSatang: before?.netSatang ?? 0,
      };
    }),
    document: {
      id: request.documentId,
      seriesId: document.seriesId,
      docNo: document.docNo,
      taxProfileId: facts.taxProfileId,
      shopName: facts.shopName,
      issuedAt: refundedAt,
    },
  };
}

function moneyProblem(error: unknown): unknown {
  if (!(error instanceof MoneyError)) return error;
  // อีกแท็บคืนไปแล้วระหว่างที่หน้านี้เปิดอยู่
  const isChanged = error.code === 'refund_exceeds_remaining';
  return new LocalError(isChanged ? 'amount_changed' : 'invalid_data', { cause: error });
}

const refundedBillOf = ({ order, documentNo }: SoldBill): RefundedBill => ({
  documentNo,
  lines: order.lines.map(({ productId, name, sellBy, unitName, trackStock, modifiers }, index) => ({
    lineNo: index + 1,
    ...{ productId, name, sellBy, unitName, trackStock },
    modifiers: modifiers.map((modifier) => modifier.name),
  })),
});

/** `null` คือการคืนเงินของรหัสงานนี้ไม่ได้ถูกบันทึก */
export function readRefund(database: DeviceDatabase, opId: string): Promise<LocalRefund | null> {
  const { state, operations, staff } = database;
  return withLocalErrors(() =>
    database.transaction('r', [state, operations, staff], async () => {
      await database.requireDevice();
      const operation = await operations.get({ opId });
      return operation ? describeRefund(database, operation) : null;
    }),
  );
}

/**
 * บันทึกใบคืนเงินพร้อมออกเลขในครั้งเดียว จ่ายเงินให้ลูกค้าได้หลังฟังก์ชันนี้สำเร็จเท่านั้น
 * สั่งซ้ำด้วยคำขอเดิมได้ใบเดิม ยอดที่คืนได้เปลี่ยนไปแล้วได้ `amount_changed` และเลขไม่ถูกใช้
 */
export function recordRefund(
  database: DeviceDatabase,
  request: RefundRequest,
): Promise<LocalRefund> {
  const { state, operations, staff, shops, taxProfiles } = database;
  const { opId, refundId, orderId, refundedAt } = request;
  return withLocalErrors(() =>
    database.transaction('rw', [state, operations, staff, shops, taxProfiles], async () => {
      await database.requireSaleTab();
      const existing = await operations.get({ opId });
      if (existing) return describeRefund(database, existing);
      if ((await database.readState('shift'))?.id !== request.shiftId) {
        throw new LocalError('no_shift');
      }
      const bill = await readSoldBill(database, request);
      const shop = await shops.toCollection().first();
      if (!shop) throw new LocalError('invalid_data');
      const { order } = bill;
      const refunds = await refundsOfBill(database, orderId, request.server);
      const refunded = sumRefunded(order, refunds);
      const at = new Date(refundedAt);
      const facts = {
        order,
        refunded,
        taxProfileId: taxProfileOf(at, shop.timezone, await taxProfiles.toArray()),
        shopName: shop.name,
        businessDate: businessDate({
          at,
          timeZone: shop.timezone,
          dayCutover: shop.dayCutover,
        }),
      };
      const recorded = await recordWithDocument(database, {
        opId,
        docType: 'refund_slip',
        refundedBill: refundedBillOf(bill),
        build: (document) => {
          const payload = buildOrThrow(request, { ...facts, document });
          return [
            { opId, type: 'refund.create', entityId: refundId, occurredAt: refundedAt, payload },
          ];
        },
      });
      const [operation] = recorded.operations;
      if (!operation) throw new LocalError('storage_failed');
      return describeRefund(database, operation);
    }),
  );
}

function taxProfileOf(
  soldAt: Date,
  timeZone: string,
  taxProfiles: PullResponse['taxProfiles'],
): string {
  try {
    return findTaxProfile({ soldAt, timeZone, taxProfiles }).id;
  } catch (error) {
    if (error instanceof MoneyError) throw new LocalError('no_tax_info', { cause: error });
    throw error;
  }
}

/** ใบที่เซิร์ฟเวอร์อ่านไม่ได้จะถูกกัก จึงต้องหยุดก่อนบันทึก */
function buildOrThrow(request: RefundRequest, facts: RefundFacts): RefundCreate & NamedDocument {
  let refund: RefundCreate & NamedDocument;
  try {
    refund = buildRefund(request, facts);
  } catch (error) {
    throw moneyProblem(error);
  }
  const { success, error } = refundCreateSchema.safeParse(refund);
  if (!success) throw new LocalError('invalid_data', { cause: error });
  return refund;
}
