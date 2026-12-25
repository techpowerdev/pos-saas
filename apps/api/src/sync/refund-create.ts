import {
  calculateRefund,
  formatDocumentNo,
  MoneyError,
  REFUND_CLOCK_SLACK_MS,
  type RefundCreate,
  refundCreateSchema,
  refundTax,
  type TaxCategory,
  type TaxTotals,
  toJsonNames,
} from '@pos/core';
import { audit } from '../account/index.ts';
import type { ShopTransaction } from '../platform/index.ts';
import { defineHandler, type ReceivedOperation, Rejected, type Sender } from './handler.ts';
import { requireDocument } from './order-check.ts';
import { requireRecentTimes } from './time.ts';

type Operation = ReceivedOperation<RefundCreate>;

/**
 * คืนเงินหรือยกเลิกทั้งบิล: บันทึกใบคืน รายการ เอกสาร สต๊อก และประวัติ
 * เครื่องคิดเงินที่คืน เซิร์ฟเวอร์คิด VAT จากใบที่รับแล้ว ใบที่มาสลับลำดับจึงรับได้ (ADR D3-01)
 */
export const createRefund = defineHandler(refundCreateSchema, async (tx, sender, operation) => {
  const { payload: refund } = operation;
  requireDocument(operation, refund.document, refund.refundedAt);
  await requireRecentTimes(tx, operation, {
    refundedAt: refund.refundedAt,
    'document.issuedAt': refund.document.issuedAt,
  });
  const context = await requireContext(tx, sender, operation);
  // ล็อกตัวเดียวกับ pos.check_refund ใบคืนของบิลเดียวกันจึงต่อคิว และอ่านยอดที่คืนไปแล้วได้ครบ
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text, 0))', [
    refund.orderId,
  ]);
  const order = await readOrder(tx, sender.shopId, refund.orderId);
  if (order.isTaxInvoice) throw new Rejected('refund_not_supported', 'orderId');
  requireAmounts(order, refund);
  requireRemaining(order, refund);

  await insertRefund(tx, sender, operation, { order, approvedBy: context.approvedBy });
  await returnStock(tx, sender.shopId, operation.entityId, context.branchId);
  await auditRefund(tx, sender, operation, { ...context, receiptNo: order.receiptNo });
});

type Context = { branchId: string; prefix: string; approvedBy: string };

/** ตรวจวัน กะ ผู้อนุมัติ และสิ่งที่ใบคืนอ้างถึง */
async function requireContext(
  tx: ShopTransaction,
  { shopId, deviceId, registerId }: Sender,
  { payload: refund, waived, reviewedBy }: Operation,
): Promise<Context> {
  const { rows } = await tx.query<{
    branch_id: string;
    date_ok: boolean;
    shift_time_ok: boolean | null;
    approver_ok: boolean;
    prefix: string | null;
    sale_time_ok: boolean | null;
    tax_profile_ok: boolean;
  }>(
    `SELECT r.branch_id,
       ($4::timestamptz AT TIME ZONE s.timezone)::date - $3::date IN (0, 1) AS date_ok,
       -- กะเป็นของเครื่อง (ADR B5-01) และเผื่อร้านแก้นาฬิกากลางกะ
       (SELECT $4::timestamptz >= opened_at - interval '1 day' FROM pos.shifts
        WHERE shop_id = s.id AND id = $5 AND device_id = $6) AS shift_time_ok,
       EXISTS (SELECT 1 FROM pos.staff
               WHERE shop_id = s.id AND id = $7 AND role = 'owner') AS approver_ok,
       (SELECT prefix FROM pos.doc_series
        WHERE shop_id = s.id AND id = $8 AND device_id = $6 AND doc_type = 'refund_slip') AS prefix,
       (SELECT $4::timestamptz >= sold_at - $11 * interval '1 millisecond' FROM pos.orders
        WHERE shop_id = s.id AND id = $9) AS sale_time_ok,
       EXISTS (SELECT 1 FROM pos.shop_tax_profiles
               WHERE shop_id = s.id AND id = $10) AS tax_profile_ok
     FROM pos.shops s JOIN pos.registers r ON r.shop_id = s.id AND r.id = $2
     WHERE s.id = $1`,
    [
      shopId,
      registerId,
      refund.businessDate,
      refund.refundedAt,
      refund.shiftId,
      deviceId,
      refund.approvedBy,
      refund.document.seriesId,
      refund.orderId,
      refund.document.taxProfileId,
      REFUND_CLOCK_SLACK_MS,
    ],
  );
  const context = rows[0];
  if (!context) throw new Error('ไม่พบจุดคิดเงินของเครื่อง');
  const skipsTime = waived.includes('wrong_time');
  if (!context.date_ok && !skipsTime) throw new Rejected('wrong_time', 'businessDate');
  // เรื่องเวลาของกะต้องให้เจ้าของเห็นก่อนเรื่องผู้อนุมัติ จึงต้องรู้ก่อนว่ามีกะนี้
  if (context.shift_time_ok === null) throw new Rejected('missing_reference', 'shiftId');
  if (!context.shift_time_ok && !skipsTime) throw new Rejected('wrong_time', 'shiftId');
  // บิลที่ยังไม่มีตรวจเวลาอีกครั้งเมื่อบิลมาถึง
  if (context.sale_time_ok === false && !skipsTime) throw new Rejected('wrong_time', 'orderId');
  // เจ้าของที่กดรับคือผู้อนุมัติแทน
  const approvedBy = context.approver_ok
    ? refund.approvedBy
    : waived.includes('approval_required')
      ? reviewedBy
      : null;
  if (!approvedBy) throw new Rejected('approval_required', 'approvedBy');
  if (context.sale_time_ok === null) throw new Rejected('missing_reference', 'orderId');
  if (!context.prefix) throw new Rejected('missing_reference', 'document.seriesId');
  if (!context.tax_profile_ok) throw new Rejected('missing_reference', 'document.taxProfileId');
  return { branchId: context.branch_id, prefix: context.prefix, approvedBy };
}

type OrderLine = {
  qtyMilli: number;
  netSatang: number;
  taxCategory: TaxCategory;
  /** รวมทุกใบที่รับแล้ว */
  refundedQtyMilli: number;
  refundedSatang: number;
};
type Order = {
  calcVersion: number;
  vatRateBp: number | null;
  vatableGrossSatang: number;
  vatSatang: number;
  isTaxInvoice: boolean;
  receiptNo: string;
  refunded: Pick<TaxTotals, 'vatableGrossSatang' | 'vatSatang'>;
  /** เรียงตามลำดับในบิล */
  lines: OrderLine[];
};

async function readOrder(tx: ShopTransaction, shopId: string, orderId: string): Promise<Order> {
  const { rows } = await tx.query<Omit<Order, 'receiptNo'> & { prefix: string; docNo: number }>(
    // ยอดเงินออกมาใน JSON เพราะ bigint ที่อ่านตรง ๆ ได้เป็นข้อความ
    `SELECT o.calc_version AS "calcVersion", o.vat_rate_bp AS "vatRateBp",
       to_json(o.vatable_gross_satang) AS "vatableGrossSatang",
       to_json(o.vat_satang) AS "vatSatang",
       EXISTS (SELECT 1 FROM pos.documents WHERE shop_id = $1 AND order_id = $2
               AND doc_type IN ('tax_abbreviated', 'tax_full')) AS "isTaxInvoice",
       s.prefix, to_json(d.doc_no) AS "docNo",
       (SELECT json_build_object(
                 'vatableGrossSatang', coalesce(sum(vatable_gross_satang), 0),
                 'vatSatang', coalesce(sum(vat_satang), 0))
        FROM pos.refunds WHERE shop_id = $1 AND order_id = $2) AS refunded,
       (SELECT json_agg(json_build_object(
                 'qtyMilli', i.qty_milli, 'netSatang', i.net_satang,
                 'taxCategory', i.tax_category,
                 'refundedQtyMilli', coalesce(b.qty_milli, 0),
                 'refundedSatang', coalesce(b.net_satang, 0)) ORDER BY i.line_no)
        FROM pos.order_items i LEFT JOIN (
          SELECT line_no, sum(qty_milli) AS qty_milli, sum(net_satang) AS net_satang
          FROM pos.refund_items WHERE shop_id = $1 AND order_id = $2 GROUP BY line_no
        ) b USING (line_no)
        WHERE i.shop_id = $1 AND i.order_id = $2) AS lines
     FROM pos.orders o
     JOIN pos.documents d ON d.shop_id = $1 AND d.order_id = o.id
       AND d.doc_type IN ('receipt', 'tax_abbreviated')
     JOIN pos.doc_series s ON s.shop_id = $1 AND s.id = d.series_id
     WHERE o.shop_id = $1 AND o.id = $2`,
    [shopId, orderId],
  );
  const row = rows[0];
  if (!row) throw new Error('บิลที่จะคืนไม่มีเอกสาร');
  const { prefix, docNo, ...order } = row;
  return { ...order, receiptNo: formatDocumentNo(prefix, docNo) };
}

/** เงินคืนตรงสูตรจากสิ่งที่เครื่องรู้ตอนคิด */
function requireAmounts(order: Order, { kind, totalSatang, lines }: RefundCreate): void {
  const known = lines.flatMap(
    ({ lineNo, refundedQtyMilli: qtyMilli, refundedSatang: netSatang }) =>
      qtyMilli > 0 ? [{ lineNo, qtyMilli, netSatang }] : [],
  );
  let expected: ReturnType<typeof calculateRefund>;
  try {
    expected = calculateRefund(order, known, lines);
  } catch (error) {
    if (!(error instanceof MoneyError)) throw error;
    const exceeds = error.code === 'refund_exceeds_remaining';
    throw new Rejected(exceeds ? 'refund_exceeds_order' : 'amount_mismatch', error.field);
  }
  const amounts = new Map(expected.lines.map(({ lineNo, netSatang }) => [lineNo, netSatang]));
  const wrong = lines.findIndex(({ lineNo, netSatang }) => amounts.get(lineNo) !== netSatang);
  if (wrong >= 0) throw new Rejected('amount_mismatch', `lines.${wrong}.netSatang`);
  if (expected.totalSatang !== totalSatang) throw new Rejected('amount_mismatch', 'totalSatang');
  if (expected.kind !== kind) throw new Rejected('amount_mismatch', 'kind');
}

/** รวมกับใบที่รับแล้วไม่เกินบิล เกินได้เมื่ออีกเครื่องคืนไปแล้วโดยเครื่องนี้ไม่รู้ */
function requireRemaining({ lines: sold }: Order, { lines }: RefundCreate): void {
  for (const [index, { lineNo, qtyMilli, netSatang }] of lines.entries()) {
    const line = sold[lineNo - 1];
    if (
      !line ||
      line.refundedQtyMilli + qtyMilli > line.qtyMilli ||
      line.refundedSatang + netSatang > line.netSatang
    ) {
      throw new Rejected('refund_exceeds_order', `lines.${index}`);
    }
  }
}

async function insertRefund(
  tx: ShopTransaction,
  { shopId, registerId, deviceId }: Sender,
  { entityId: refundId, payload: refund, payloadHash }: Operation,
  { order, approvedBy }: { order: Order; approvedBy: string },
): Promise<void> {
  const { orderId, document, businessDate, lines } = refund;
  const tax = refundTax(
    order,
    order.refunded,
    lines.map(({ lineNo, netSatang }) => ({
      netSatang,
      taxCategory: (order.lines[lineNo - 1] as OrderLine).taxCategory,
    })),
  );
  await tx.query(
    `INSERT INTO pos.refunds
       (shop_id, id, order_id, register_id, device_id, shift_id, kind, reason, staff_id,
        approved_by, refunded_at, business_date, line_count, total_satang, vatable_gross_satang,
        exempt_satang, vat_satang, method, payload_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
    [
      shopId,
      refundId,
      orderId,
      registerId,
      deviceId,
      refund.shiftId,
      refund.kind,
      refund.reason,
      refund.staffId,
      approvedBy,
      refund.refundedAt,
      businessDate,
      lines.length,
      refund.totalSatang,
      tax.vatableGrossSatang,
      tax.exemptSatang,
      tax.vatSatang,
      refund.method,
      payloadHash,
    ],
  );
  await tx.query(
    // `restock` ของสินค้าที่ไม่ตัดสต๊อกบอกว่ายังไม่ได้ทำ รายงานจึงไม่คิดต้นทุน (spec D3)
    `INSERT INTO pos.refund_items
       (shop_id, refund_id, order_id, line_no, qty_milli, net_satang, restock)
     SELECT $1, $2, $3, line.line_no, line.qty_milli, line.net_satang,
            line.restock
     FROM jsonb_to_recordset($4) AS line (
       line_no integer, qty_milli bigint, net_satang bigint, restock boolean)`,
    [shopId, refundId, orderId, JSON.stringify(toJsonNames(lines))],
  );
  await tx.query(
    `INSERT INTO pos.documents
       (shop_id, id, series_id, doc_no, doc_type, order_id, refund_id, tax_profile_id, issued_at,
        business_date, shop_name)
     VALUES ($1, $2, $3, $4, 'refund_slip', $5, $6, $7, $8, $9, $10)`,
    [
      shopId,
      document.id,
      document.seriesId,
      document.docNo,
      orderId,
      refundId,
      document.taxProfileId,
      document.issuedAt,
      businessDate,
      document.shopName,
    ],
  );
}

/** ของที่ตัดสต๊อกและยังไม่ได้ใช้กลับเข้าสาขาที่รับคืน ซึ่งอาจไม่ใช่สาขาที่ขาย */
async function returnStock(
  tx: ShopTransaction,
  shopId: string,
  refundId: string,
  branchId: string,
): Promise<void> {
  // เรียงตามสินค้าเหมือนตอนขาย สองเครื่องจึงล็อกยอดคงเหลือตามลำดับเดียวกัน
  await tx.query(
    `INSERT INTO pos.stock_movements
       (shop_id, id, branch_id, product_id, delta_milli, reason, source_id, source_line,
        unit_cost_satang, staff_id, occurred_at)
     SELECT $1, uuidv7(), $3, i.product_id, b.qty_milli, 'refund', r.id, b.line_no,
            i.unit_cost_satang, r.staff_id, r.refunded_at
     FROM pos.refunds r
     JOIN pos.refund_items b ON b.shop_id = $1 AND b.refund_id = r.id
     JOIN pos.order_items i ON i.shop_id = $1 AND i.order_id = b.order_id AND i.line_no = b.line_no
     WHERE r.shop_id = $1 AND r.id = $2 AND b.restock AND i.track_stock
     ORDER BY i.product_id, b.line_no`,
    [shopId, refundId, branchId],
  );
}

async function auditRefund(
  tx: ShopTransaction,
  { shopId, deviceId }: Sender,
  { payload: refund }: Operation,
  { prefix, approvedBy, receiptNo }: Context & { receiptNo: string },
): Promise<void> {
  await audit(tx, {
    shopId,
    deviceId,
    staffId: refund.staffId,
    approvedBy,
    action: `order.${refund.kind}`,
    entity: 'order',
    entityId: refund.orderId,
    after: {
      refund_no: formatDocumentNo(prefix, refund.document.docNo),
      receipt_no: receiptNo,
      total_satang: refund.totalSatang,
      method: refund.method,
      reason: refund.reason,
    },
    occurredAt: refund.refundedAt,
  });
}
