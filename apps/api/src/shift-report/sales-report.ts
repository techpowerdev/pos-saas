import {
  averageBill,
  dayGrossProfit,
  daysInRange,
  fillHours,
  type HourSales,
  netSales,
  type SalesGroup,
  type SalesReport,
  type SalesReportQuery,
  sumGrossProfit,
} from '@pos/core';
import type { Database, ShopTransaction } from '../platform/index.ts';
import { readQuarantineTotals } from '../sync/index.ts';
import { perRow, type ReportScope, readReportScope } from './report-range.ts';

const TOP_PRODUCT_COUNT = 10;

/**
 * อ่านทุกยอดในคำสั่งเดียว บิลที่เข้ามาระหว่างอ่านจึงไม่ทำให้ยอดรวมต่างจากยอดแยก
 * แยกกลุ่มตามวันและอัตรา VAT แล้วให้ `core` คิดกำไร
 */
const SALES_SQL = `
  WITH sold AS MATERIALIZED (
    SELECT o.id, o.business_date, o.vat_rate_bp, o.total_satang, o.vat_satang,
           o.service_charge_satang,
           extract(hour FROM o.sold_at AT TIME ZONE s.timezone)::int AS hour
    FROM pos.orders o JOIN pos.shops s ON s.id = o.shop_id
    WHERE o.shop_id = $1 AND o.business_date BETWEEN $2 AND $3
  ), items AS MATERIALIZED (
    SELECT sold.business_date, sold.vat_rate_bp, i.product_id,
           sum(i.qty_milli) AS qty_milli,
           sum(i.net_satang - i.service_charge_satang) AS product_satang,
           coalesce(sum(i.unit_cost_satang * i.qty_milli), 0) AS cost_milli_satang,
           count(i.unit_cost_satang) AS costed_lines,
           count(*) - count(i.unit_cost_satang) AS uncosted_lines,
           coalesce(sum(i.net_satang) FILTER (
             WHERE i.unit_cost_satang IS NULL AND i.tax_category = 'vat'), 0) AS uncosted_vatable,
           coalesce(sum(i.net_satang) FILTER (
             WHERE i.unit_cost_satang IS NULL AND i.tax_category = 'exempt'), 0) AS uncosted_exempt
    FROM sold ${perRow('pos.order_items i WHERE i.shop_id = $1 AND i.order_id = sold.id', 'i')}
    GROUP BY 1, 2, 3
  ), bills AS (
    SELECT business_date, vat_rate_bp, count(*) AS bill_count,
           sum(total_satang) AS total_satang, sum(vat_satang) AS vat_satang
    FROM sold GROUP BY 1, 2
  ), costs AS (
    SELECT business_date, vat_rate_bp, sum(cost_milli_satang) AS cost_milli_satang,
           sum(costed_lines) AS costed_lines, sum(uncosted_vatable) AS uncosted_vatable,
           sum(uncosted_exempt) AS uncosted_exempt
    FROM items GROUP BY 1, 2
  ), refunded AS MATERIALIZED (
    -- นับในวันที่คืน แต่ใช้อัตรา VAT ของบิลเดิม
    SELECT r.id, r.order_id, r.business_date, o.vat_rate_bp, r.total_satang, r.vat_satang, r.method
    FROM pos.refunds r JOIN pos.orders o ON o.shop_id = $1 AND o.id = r.order_id
    WHERE r.shop_id = $1 AND r.business_date BETWEEN $2 AND $3
  ), refunded_costs AS (
    SELECT f.business_date, f.vat_rate_bp,
           -- ของที่ทำหรือใช้ไปแล้วเกิดต้นทุนแล้ว จึงไม่ได้ต้นทุนคืน
           coalesce(sum(i.unit_cost_satang * b.qty_milli) FILTER (WHERE b.restock), 0)
             AS cost_milli_satang,
           count(i.unit_cost_satang) AS costed_lines,
           coalesce(sum(b.net_satang) FILTER (
             WHERE i.unit_cost_satang IS NULL AND i.tax_category = 'vat'), 0) AS uncosted_vatable,
           coalesce(sum(b.net_satang) FILTER (
             WHERE i.unit_cost_satang IS NULL AND i.tax_category = 'exempt'), 0) AS uncosted_exempt
    FROM refunded f
    ${perRow('pos.refund_items b WHERE b.shop_id = $1 AND b.refund_id = f.id', 'b')}
    ${perRow(
      `pos.order_items i
       WHERE i.shop_id = $1 AND i.order_id = f.order_id AND i.line_no = b.line_no`,
      'i',
    )}
    GROUP BY 1, 2
  ), refund_slips AS (
    SELECT business_date, vat_rate_bp, count(*) AS refund_count,
           sum(total_satang) AS total_satang, sum(vat_satang) AS vat_satang
    FROM refunded GROUP BY 1, 2
  )
  SELECT
    (SELECT coalesce(sum(service_charge_satang), 0)::float8 FROM sold) AS "serviceChargeSatang",
    (SELECT coalesce(json_agg(json_build_object(
        'date', b.business_date, 'billCount', b.bill_count, 'vatRateBp', b.vat_rate_bp,
        'totalSatang', b.total_satang, 'vatSatang', b.vat_satang,
        'costMilliSatang', c.cost_milli_satang, 'costedLineCount', c.costed_lines,
        'uncostedVatableSatang', c.uncosted_vatable, 'uncostedExemptSatang', c.uncosted_exempt
      )), '[]')
     FROM bills b JOIN costs c ON c.business_date = b.business_date
       AND c.vat_rate_bp IS NOT DISTINCT FROM b.vat_rate_bp) AS groups,
    (SELECT coalesce(json_agg(json_build_object(
        'date', b.business_date, 'refundCount', b.refund_count, 'vatRateBp', b.vat_rate_bp,
        'totalSatang', b.total_satang, 'vatSatang', b.vat_satang,
        'costMilliSatang', c.cost_milli_satang, 'costedLineCount', c.costed_lines,
        'uncostedVatableSatang', c.uncosted_vatable, 'uncostedExemptSatang', c.uncosted_exempt
      )), '[]')
     FROM refund_slips b JOIN refunded_costs c ON c.business_date = b.business_date
       AND c.vat_rate_bp IS NOT DISTINCT FROM b.vat_rate_bp) AS "refundGroups",
    (SELECT coalesce(json_agg(m), '[]') FROM (
       SELECT method, sum(total_satang) AS "amountSatang" FROM refunded
       GROUP BY method HAVING sum(total_satang) > 0 ORDER BY 2 DESC, 1
     ) m) AS "refundMethods",
    (SELECT coalesce(json_agg(h), '[]') FROM (
       SELECT hour, sum(total_satang) AS "totalSatang" FROM sold WHERE $2 = $3 GROUP BY hour
     ) h) AS hours,
    (SELECT coalesce(json_agg(p), '[]') FROM (
       SELECT p.method, sum(p.amount_satang) AS "amountSatang"
       FROM sold ${perRow('pos.payments p WHERE p.shop_id = $1 AND p.order_id = sold.id', 'p')}
       GROUP BY p.method ORDER BY 2 DESC, 1
     ) p) AS payments,
    (SELECT coalesce(json_agg(t), '[]') FROM (
       SELECT i.product_id AS "productId", p.name, p.unit_name AS "unitName",
              sum(i.qty_milli) AS "qtyMilli", sum(i.product_satang) AS "totalSatang"
       FROM items i JOIN pos.products p ON p.shop_id = $1 AND p.id = i.product_id
       GROUP BY i.product_id, p.name, p.unit_name
       ORDER BY 5 DESC, 4 DESC, 1 LIMIT ${TOP_PRODUCT_COUNT}
     ) t) AS "topProducts",
    (SELECT json_build_object(
        'productCount', count(DISTINCT product_id) FILTER (WHERE uncosted_lines > 0),
        'totalSatang', coalesce(sum(uncosted_vatable + uncosted_exempt), 0))
     FROM items) AS uncosted`;

type SalesRow = Pick<
  SalesReport,
  'payments' | 'serviceChargeSatang' | 'topProducts' | 'uncosted'
> & {
  groups: (SalesGroup & { date: string; billCount: number })[];
  refundGroups: (SalesGroup & { date: string; refundCount: number })[];
  refundMethods: SalesReport['refunds']['methods'];
  hours: HourSales[];
};

const REGISTERS_SQL = `
  SELECT d.id, r.name, d.pending_ops AS "pendingOps", d.last_seen_at AS "lastSeenAt"
  FROM pos.devices d JOIN pos.registers r ON r.shop_id = $1 AND r.id = d.register_id
  WHERE d.shop_id = $1 AND d.revoked_at IS NULL
  ORDER BY r.code, d.enrolled_at`;

type RegisterRow = Omit<SalesReport['registers'][number], 'lastSeenAt'> & {
  lastSeenAt: Date | null;
};

const total = (values: readonly { totalSatang: number }[]) =>
  values.reduce((sum, { totalSatang }) => sum + totalSatang, 0);

export function readSalesReport(
  database: Database,
  shopId: string,
  query: SalesReportQuery,
): Promise<SalesReport> {
  return database.withShop(
    shopId,
    async (tx) => {
      const scope = await readReportScope(tx, shopId, query);
      return (await readSales(tx, shopId, scope)).report;
    },
    { heavy: true },
  );
}

type DayProfit = { date: string; grossProfitSatang: number | null };

export async function readSales(
  tx: ShopTransaction,
  shopId: string,
  { range, readAt, dayCutover }: ReportScope,
): Promise<{ report: SalesReport; dayProfits: DayProfit[] }> {
  // อ่านก่อนยอดขาย บิลที่เจ้าของรับระหว่างนี้จึงไม่หายไปจากทั้งสองยอด
  const quarantined = await readQuarantineTotals(tx, shopId);
  const { rows: registers } = await tx.query<RegisterRow>(REGISTERS_SQL, [shopId]);
  const { rows } = await tx.query<SalesRow>(SALES_SQL, [shopId, range.from, range.to]);
  // คำสั่งนี้ไม่มี FROM ชั้นนอก จึงได้หนึ่งแถวเสมอ
  const row = rows[0] as SalesRow;
  const { groups, refundGroups, hours, payments, topProducts, uncosted } = row;

  const byDate = Map.groupBy(groups, ({ date }) => date);
  const refundsByDate = Map.groupBy(refundGroups, ({ date }) => date);
  const days = daysInRange(range).map((date) => {
    const found = byDate.get(date) ?? [];
    return {
      date,
      billCount: found.reduce((sum, { billCount }) => sum + billCount, 0),
      totalSatang: total(found),
      refundSatang: total(refundsByDate.get(date) ?? []),
    };
  });
  const totalSatang = total(days);
  const refundSatang = total(refundGroups);
  const billCount = days.reduce((sum, day) => sum + day.billCount, 0);
  const dayProfits = days.map(({ date }) => ({
    date,
    grossProfitSatang: dayGrossProfit(byDate.get(date) ?? [], refundsByDate.get(date)),
  }));
  const report: SalesReport = {
    from: range.from,
    to: range.to,
    readAt: readAt.toISOString(),
    billCount,
    totalSatang,
    netSatang: netSales({ totalSatang, refundSatang }),
    refunds: {
      count: refundGroups.reduce((sum, { refundCount }) => sum + refundCount, 0),
      totalSatang: refundSatang,
      methods: row.refundMethods,
    },
    serviceChargeSatang: row.serviceChargeSatang,
    averageSatang: averageBill(totalSatang, billCount),
    grossProfitSatang: sumGrossProfit(dayProfits.map(({ grossProfitSatang }) => grossProfitSatang)),
    uncosted,
    days,
    hours: fillHours(hours, Number(dayCutover.slice(0, 2))),
    payments,
    topProducts,
    registers: registers.map((register) => ({
      ...register,
      lastSeenAt: register.lastSeenAt?.toISOString() ?? null,
    })),
    quarantined: { billCount: quarantined.billCount, totalSatang: quarantined.totalSatang },
  };
  return { report, dayProfits };
}
