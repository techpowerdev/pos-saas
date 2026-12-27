import {
  exportProblem,
  type ReportRange,
  type SalesExport,
  type SalesReportQuery,
  type ShiftSummary,
} from '@pos/core';
import { AppError, type Database, type ShopTransaction } from '../platform/index.ts';
import { readReportScope } from './report-range.ts';
import { readSales } from './sales-report.ts';
import { type DocumentNo, documentNo, readShiftsInRange } from './shift-report.ts';

type Bill = SalesExport['bills'][number];
type Refund = SalesExport['refunds'][number];
type Movement = SalesExport['movements'][number];

/** ข้อมูลของไฟล์ Excel ทุกส่วนอ่านจากภาพเดียวกัน บิลที่เข้ามาระหว่างอ่านจึงไม่ทำให้ยอดไม่ตรง */
export function readSalesExport(
  database: Database,
  shopId: string,
  query: SalesReportQuery,
): Promise<SalesExport> {
  return database.withShopSnapshot(shopId, async (tx) => {
    const scope = await readReportScope(tx, shopId, query);
    const { range, shopName, timeZone } = scope;
    // ตรวจก่อนอ่านรายการทั้งหมด ช่วงที่ใหญ่เกินจึงไม่กินหน่วยความจำของเซิร์ฟเวอร์
    const problem = exportProblem(await countBills(tx, shopId, range));
    if (problem) throw new AppError(409, 'export_too_large', problem);
    const { report, dayProfits } = await readSales(tx, shopId, scope);
    const shifts = await readShiftsInRange(tx, shopId, range);
    return {
      shopName,
      timeZone,
      report,
      dayProfits,
      bills: await readBills(tx, shopId, range),
      refunds: await readRefunds(tx, shopId, range),
      shifts,
      movements: await readMovements(tx, shopId, shifts),
    };
  });
}

const IN_RANGE = 'o.shop_id = $1 AND o.business_date BETWEEN $2 AND $3';

/**
 * เลขเอกสารของบิลหรือใบคืนทั้งชุดในคำสั่งเดียว ไม่ค้นทีละใบ
 * เพราะเมื่อสถิติเก่า ฐานข้อมูลอาจเลือกดัชนีตามวันแล้วไล่เอกสารทั้งร้านทุกใบจนหมดเวลา
 */
async function readDocumentNos(
  tx: ShopTransaction,
  shopId: string,
  owner: 'order_id' | 'refund_id',
  ids: readonly string[],
): Promise<(id: string) => string> {
  const types = owner === 'order_id' ? ['receipt', 'tax_abbreviated'] : ['refund_slip'];
  const { rows } = await tx.query<{ id: string } & DocumentNo>(
    `SELECT d.${owner} AS id, ds.prefix, d.doc_no::int AS "docNo"
     FROM pos.documents d JOIN pos.doc_series ds ON ds.shop_id = $1 AND ds.id = d.series_id
     WHERE d.shop_id = $1 AND d.${owner} = ANY($2::uuid[]) AND d.doc_type = ANY($3::text[])`,
    [shopId, ids, types],
  );
  const byId = new Map(rows.map((row) => [row.id, documentNo(row)]));
  return (id) => {
    const found = byId.get(id);
    if (!found) throw new Error(`ไม่พบเอกสารของ ${owner} ${id}`);
    return found;
  };
}

async function countBills(tx: ShopTransaction, shopId: string, { from, to }: ReportRange) {
  const { rows } = await tx.query<{ billCount: number; lineCount: number }>(
    `SELECT count(*)::int AS "billCount", coalesce(sum(o.line_count), 0)::int AS "lineCount"
     FROM pos.orders o WHERE ${IN_RANGE}`,
    [shopId, from, to],
  );
  return rows[0] ?? { billCount: 0, lineCount: 0 };
}

type BillRow = Pick<Bill, 'businessDate' | 'registerName' | 'staffName'> & {
  id: string;
  soldAt: Date;
  shiftOpenedAt: Date;
  amounts: Pick<Bill, 'totalSatang' | 'serviceChargeSatang' | 'vatSatang'>;
  items: Pick<Bill, 'grossSatang' | 'discountSatang' | 'lines'>;
  /** `null` เมื่อลดจนเหลือ 0 จึงไม่มีการรับเงิน */
  payments: Bill['payments'] | null;
};

/**
 * รายการและการรับเงินอ่านทีละบิลผ่านดัชนี ไม่ใช้ join
 * เพราะเมื่อฐานข้อมูลยังไม่มีสถิติ แผนของ join ก้อนใหญ่ช้าจนหมดเวลา
 */
async function readBills(
  tx: ShopTransaction,
  shopId: string,
  { from, to }: ReportRange,
): Promise<Bill[]> {
  const { rows } = await tx.query<BillRow>(
    `SELECT o.id, o.business_date::text AS "businessDate", o.sold_at AS "soldAt",
       g.name AS "registerName", st.name AS "staffName", s.opened_at AS "shiftOpenedAt",
       json_build_object('totalSatang', o.total_satang,
         'serviceChargeSatang', o.service_charge_satang, 'vatSatang',
         CASE WHEN o.vat_rate_bp IS NOT NULL THEN o.vat_satang END) AS amounts,
       (SELECT json_build_object(
          'grossSatang', sum(i.gross_satang),
          'discountSatang', sum(i.line_discount_satang + i.bill_discount_satang),
          'lines', json_agg(json_build_object(
          'name', i.name, 'unitName', i.unit_name, 'qtyMilli', i.qty_milli,
          'modifiers', jsonb_path_query_array(i.modifiers, '$[*].name'),
          'unitPriceSatang', i.unit_price_satang + i.modifiers_satang,
          'discountSatang', i.line_discount_satang + i.bill_discount_satang,
          'serviceChargeSatang', i.service_charge_satang,
          'netSatang', i.net_satang) ORDER BY i.line_no))
        FROM pos.order_items i WHERE i.shop_id = $1 AND i.order_id = o.id) AS items,
       (SELECT json_agg(json_build_object('method', p.method, 'amountSatang', p.amount_satang)
                        ORDER BY p.seq)
        FROM pos.payments p WHERE p.shop_id = $1 AND p.order_id = o.id) AS payments
     FROM pos.orders o
     JOIN pos.registers g ON g.shop_id = $1 AND g.id = o.register_id
     JOIN pos.staff st ON st.shop_id = $1 AND st.id = o.staff_id
     JOIN pos.shifts s ON s.shop_id = $1 AND s.id = o.shift_id
     WHERE ${IN_RANGE}
     ORDER BY o.business_date, o.sold_at, o.id`,
    [shopId, from, to],
  );
  const receiptNo = await readDocumentNos(
    tx,
    shopId,
    'order_id',
    rows.map(({ id }) => id),
  );
  return rows.map(({ id, soldAt, shiftOpenedAt, amounts, items, payments, ...bill }) => ({
    ...bill,
    ...amounts,
    ...items,
    receiptNo: receiptNo(id),
    soldAt: soldAt.toISOString(),
    shiftOpenedAt: shiftOpenedAt.toISOString(),
    payments: payments ?? [],
  }));
}

type RefundRow = Pick<Refund, 'businessDate' | 'staffName' | 'approverName'> & {
  id: string;
  orderId: string;
  refundedAt: Date;
  detail: Pick<Refund, 'method' | 'reason' | 'totalSatang' | 'items'>;
};

async function readRefunds(
  tx: ShopTransaction,
  shopId: string,
  { from, to }: ReportRange,
): Promise<Refund[]> {
  const { rows } = await tx.query<RefundRow>(
    `SELECT r.id, r.order_id AS "orderId", r.business_date::text AS "businessDate", r.refunded_at AS "refundedAt",
       st.name AS "staffName", ap.name AS "approverName",
       json_build_object('method', r.method, 'reason', r.reason, 'totalSatang', r.total_satang,
         'items', (SELECT json_agg(json_build_object('name', i.name, 'unitName', i.unit_name,
                                                     'qtyMilli', b.qty_milli) ORDER BY b.line_no)
                   FROM pos.refund_items b JOIN pos.order_items i ON i.shop_id = $1
                     AND i.order_id = b.order_id AND i.line_no = b.line_no
                   WHERE b.shop_id = $1 AND b.refund_id = r.id)) AS detail
     FROM pos.refunds r
     JOIN pos.staff st ON st.shop_id = $1 AND st.id = r.staff_id
     JOIN pos.staff ap ON ap.shop_id = $1 AND ap.id = r.approved_by
     WHERE r.shop_id = $1 AND r.business_date BETWEEN $2 AND $3
     ORDER BY r.business_date, r.refunded_at, r.id`,
    [shopId, from, to],
  );
  const slipNo = await readDocumentNos(
    tx,
    shopId,
    'refund_id',
    rows.map(({ id }) => id),
  );
  const receiptNo = await readDocumentNos(
    tx,
    shopId,
    'order_id',
    rows.map(({ orderId }) => orderId),
  );
  return rows.map(({ id, orderId, refundedAt, detail, ...refund }) => ({
    ...refund,
    ...detail,
    documentNo: slipNo(id),
    receiptNo: receiptNo(orderId),
    refundedAt: refundedAt.toISOString(),
  }));
}

type MovementRow = Pick<Movement, 'registerName' | 'staffName'> & {
  at: Date;
  detail: Pick<Movement, 'kind' | 'amountSatang' | 'reason' | 'note'>;
};

async function readMovements(
  tx: ShopTransaction,
  shopId: string,
  shifts: readonly ShiftSummary[],
): Promise<Movement[]> {
  const { rows } = await tx.query<MovementRow>(
    `SELECT m.occurred_at AS at, g.name AS "registerName", st.name AS "staffName",
       json_build_object('kind', m.kind, 'amountSatang', m.amount_satang,
                         'reason', m.reason, 'note', m.note) AS detail
     FROM pos.cash_movements m
     JOIN pos.shifts s ON s.shop_id = $1 AND s.id = m.shift_id
     JOIN pos.registers g ON g.shop_id = $1 AND g.id = s.register_id
     JOIN pos.staff st ON st.shop_id = $1 AND st.id = m.staff_id
     WHERE m.shop_id = $1 AND m.shift_id = ANY($2::uuid[]) AND m.kind IN ('pay_in', 'pay_out')
     ORDER BY m.occurred_at, m.id`,
    [shopId, shifts.map(({ id }) => id)],
  );
  return rows.map(({ at, detail, ...movement }) => ({
    ...movement,
    ...detail,
    at: at.toISOString(),
  }));
}
