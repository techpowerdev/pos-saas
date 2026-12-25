import {
  businessDate,
  calculateRefund,
  findTaxProfile,
  formatDocumentNo,
  MoneyError,
  type OrderCreate,
  orderCreateSchema,
  type PullResponse,
  type RefundCreate,
  type RefundedBill,
  type RefundLine,
  type RefundQuantity,
  refundCreateSchema,
} from '@pos/core';
import type { DeviceDatabase, IssuedDocument, Operation } from './database.ts';
import { recordWithDocument } from './document-number.ts';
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
};

/** ใบคืนเงินที่บันทึกในเครื่องแล้ว */
export type LocalRefund = Pick<
  RefundCreate,
  'orderId' | 'shiftId' | 'kind' | 'method' | 'reason' | 'totalSatang' | 'lines'
> & {
  opId: string;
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
  { opId, payload, document, refundedBill, pendingSeq }: Operation,
): Promise<LocalRefund> {
  const { data: refund, error } = refundCreateSchema.safeParse(payload);
  if (!refund) throw new LocalError('invalid_data', { cause: error });
  const { orderId, shiftId, kind, method, reason, totalSatang, lines } = refund;
  return {
    ...{ opId, orderId, shiftId, kind, method, reason, totalSatang, lines },
    at: refund.refundedAt,
    documentNo: document ? formatDocumentNo(document.prefix, document.docNo) : null,
    billNo: refundedBill?.documentNo ?? null,
    byName: await nameOf(database, refund.staffId),
    approverName: await nameOf(database, refund.approvedBy),
    isPending: pendingSeq !== undefined,
  };
}

/** ใบคืนทุกใบหลังลำดับ `seq` เรียงจากเก่าสุด ใบคืนมาหลังบิลเสมอ จึงเริ่มจากลำดับของบิลได้ */
export const refundsAfter = (database: DeviceDatabase, seq: number): Promise<Operation[]> =>
  database.operations
    .where('seq')
    .above(seq)
    .filter(({ type }) => type === 'refund.create')
    .toArray();

export async function refundsOfBill(
  database: DeviceDatabase,
  { seq, entityId }: Operation,
): Promise<LocalRefund[]> {
  const refunds: LocalRefund[] = [];
  for (const operation of await refundsAfter(database, seq)) {
    const refund = await describeRefund(database, operation);
    if (refund.orderId === entityId) refunds.push(refund);
  }
  return refunds;
}

/** จำนวนและเงินที่คืนไปแล้ว รวมต่อรายการ */
export function sumRefunded(refunds: readonly Pick<LocalRefund, 'lines'>[]): RefundLine[] {
  const totals = new Map<number, RefundLine>();
  for (const { lineNo, qtyMilli, netSatang } of refunds.flatMap(({ lines }) => lines)) {
    const before = totals.get(lineNo) ?? { lineNo, qtyMilli: 0, netSatang: 0 };
    totals.set(lineNo, {
      lineNo,
      qtyMilli: before.qtyMilli + qtyMilli,
      netSatang: before.netSatang + netSatang,
    });
  }
  return [...totals.values()];
}

export const findBill = (database: DeviceDatabase, orderId: string) =>
  database.operations
    .where('entityId')
    .equals(orderId)
    .filter(({ type }) => type === 'order.create')
    .first();

type RefundFacts = {
  order: OrderCreate;
  refunded: readonly RefundLine[];
  taxProfileId: string;
  businessDate: string;
  document: IssuedDocument;
};

/** เนื้อหาของงาน `refund.create` คิดยอดใหม่จากบิล แล้วต้องเท่ากับยอดที่เจ้าของอนุมัติ */
function buildRefund(request: RefundRequest, facts: RefundFacts): RefundCreate {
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

const refundedBillOf = (order: OrderCreate, documentNo: string): RefundedBill => ({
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
      const bill = await findBill(database, orderId);
      const { data: order, error } = orderCreateSchema.safeParse(bill?.payload);
      const shop = await shops.toCollection().first();
      // ยังไม่รู้ว่าคืนบิลที่ออกเป็นใบกำกับภาษีต้องใช้เอกสารใด (spec D3)
      if (!bill?.document || order?.document.docType !== 'receipt' || !shop) {
        throw new LocalError('invalid_data', { cause: error });
      }
      const refunded = sumRefunded(await refundsOfBill(database, bill));
      const at = new Date(refundedAt);
      const facts = {
        order,
        refunded,
        taxProfileId: taxProfileOf(at, shop.timezone, await taxProfiles.toArray()),
        businessDate: businessDate({
          at,
          timeZone: shop.timezone,
          dayCutover: shop.dayCutover,
        }),
      };
      const recorded = await recordWithDocument(database, {
        opId,
        docType: 'refund_slip',
        refundedBill: refundedBillOf(
          order,
          formatDocumentNo(bill.document.prefix, bill.document.docNo),
        ),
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
function buildOrThrow(request: RefundRequest, facts: RefundFacts): RefundCreate {
  let refund: RefundCreate;
  try {
    refund = buildRefund(request, facts);
  } catch (error) {
    throw moneyProblem(error);
  }
  const { success, error } = refundCreateSchema.safeParse(refund);
  if (!success) throw new LocalError('invalid_data', { cause: error });
  return refund;
}
