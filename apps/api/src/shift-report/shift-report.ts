import {
  businessDate,
  cashDifference,
  expectedCash,
  formatDocumentNo,
  type ReportRange,
  type SalesReportQuery,
  type ShiftDetail,
  type ShiftList,
  type ShiftSummary,
} from '@pos/core';
import { AppError, type Database, type ShopTransaction } from '../platform/index.ts';
import { perRow, readReportScope } from './report-range.ts';

/** กะเป็นของวันที่ขาย ณ เวลาเปิด ใช้กฎเดียวกับ `businessDate` ใน core */
const OPENED_ON = '((s.opened_at - shop.day_cutover::interval) AT TIME ZONE shop.timezone)::date';
const IN_RANGE = `${OPENED_ON} BETWEEN $2 AND $3`;
const BY_ID = 's.id = $2';

/**
 * อ่านทุกยอดของกะในคำสั่งเดียว บิลที่เข้ามาระหว่างอ่านจึงไม่ทำให้ยอดบิลกับยอดรับเงินไม่ตรงกัน
 * รวมยอดทีละชุดก่อนค่อยจับคู่กับกะ เพราะใบคืนและเงินเข้า-ออกไม่มีดัชนีตามกะ
 */
const shiftsSql = (condition: typeof IN_RANGE | typeof BY_ID) => `
  WITH picked AS MATERIALIZED (
    SELECT s.* FROM pos.shifts s JOIN pos.shops shop ON shop.id = s.shop_id
    WHERE s.shop_id = $1 AND ${condition}
  ), bills AS MATERIALIZED (
    SELECT o.id, o.shift_id, o.total_satang FROM pos.orders o
    WHERE o.shop_id = $1 AND o.shift_id IN (SELECT id FROM picked)
  ), sales AS (
    SELECT shift_id, count(*) AS bill_count, sum(total_satang) AS total_satang
    FROM bills GROUP BY 1
  ), paid AS (
    SELECT shift_id, json_agg(json_build_object('method', method, 'amountSatang', amount)
                              ORDER BY amount DESC, method) AS payments
    FROM (SELECT b.shift_id, p.method, sum(p.amount_satang) AS amount
          FROM bills b ${perRow('pos.payments p WHERE p.shop_id = $1 AND p.order_id = b.id', 'p')}
          GROUP BY 1, 2) m
    GROUP BY 1
  ), refunded AS (
    SELECT shift_id, sum(total_satang) AS cash_satang FROM pos.refunds
    WHERE shop_id = $1 AND method = 'cash' GROUP BY 1
  ), moved AS (
    SELECT shift_id, sum(amount_satang) FILTER (WHERE kind = 'pay_in') AS pay_in,
           sum(amount_satang) FILTER (WHERE kind = 'pay_out') AS pay_out
    FROM pos.cash_movements WHERE shop_id = $1 GROUP BY 1
  )
  SELECT s.id, g.name AS "registerName", s.opened_at AS "openedAt", opener.name AS "openedByName",
         d.revoked_at IS NOT NULL AS "isDeviceRevoked",
         json_build_object(
           'billCount', coalesce(sales.bill_count, 0),
           'totalSatang', coalesce(sales.total_satang, 0),
           'openingFloatSatang', s.opening_float_satang,
           'cashRefundsSatang', coalesce(refunded.cash_satang, 0),
           'payInSatang', coalesce(moved.pay_in, 0),
           'payOutSatang', coalesce(moved.pay_out, 0)) AS amounts,
         coalesce(paid.payments, '[]') AS payments,
         c.closed_at AS "closedAt",
         CASE WHEN c.shift_id IS NOT NULL THEN json_build_object(
           'closedByName', closer.name, 'countedSatang', c.counted_satang,
           'expectedSatang', c.expected_satang, 'reason', c.note) END AS closing,
         counting.after AS counting
  FROM picked s
  JOIN pos.registers g ON g.shop_id = $1 AND g.id = s.register_id
  JOIN pos.devices d ON d.shop_id = $1 AND d.id = s.device_id
  JOIN pos.staff opener ON opener.shop_id = $1 AND opener.id = s.opened_by
  LEFT JOIN pos.shift_closings c ON c.shop_id = $1 AND c.shift_id = s.id
  LEFT JOIN pos.staff closer ON closer.shop_id = $1 AND closer.id = c.closed_by
  LEFT JOIN sales ON sales.shift_id = s.id
  LEFT JOIN paid ON paid.shift_id = s.id
  LEFT JOIN refunded ON refunded.shift_id = s.id
  LEFT JOIN moved ON moved.shift_id = s.id
  LEFT JOIN LATERAL (
    -- จำนวนครั้งที่นับอยู่ในประวัติที่เดียว เวลาเดียวกับเวลาปิดจึงใช้ดัชนีตามเวลาได้
    SELECT a.after FROM pos.audit_logs a
    WHERE a.shop_id = $1 AND a.occurred_at = c.closed_at
      AND a.action = 'shift.close' AND a.entity_id = s.id
    LIMIT 1
  ) counting ON true
  ORDER BY s.opened_at DESC, s.id`;

type ShiftRow = Pick<
  ShiftSummary,
  'id' | 'registerName' | 'openedByName' | 'isDeviceRevoked' | 'payments'
> & {
  openedAt: Date;
  amounts: Pick<
    ShiftSummary,
    | 'billCount'
    | 'totalSatang'
    | 'openingFloatSatang'
    | 'cashRefundsSatang'
    | 'payInSatang'
    | 'payOutSatang'
  >;
  closedAt: Date | null;
  closing: Pick<
    NonNullable<ShiftSummary['closing']>,
    'closedByName' | 'countedSatang' | 'expectedSatang' | 'reason'
  > | null;
  counting: {
    count_times: number;
    first_counted_satang: number;
    first_expected_satang: number;
  } | null;
};

function summarize({ amounts, closedAt, closing, counting, ...row }: ShiftRow): ShiftSummary {
  const cashSalesSatang = row.payments.find(({ method }) => method === 'cash')?.amountSatang ?? 0;
  return {
    ...row,
    ...amounts,
    openedAt: row.openedAt.toISOString(),
    cashSalesSatang,
    serverExpectedSatang: expectedCash({ ...amounts, cashSalesSatang }),
    closing: closing &&
      closedAt && {
        ...closing,
        closedAt: closedAt.toISOString(),
        countTimes: counting?.count_times ?? 1,
        firstDifferenceSatang: counting
          ? cashDifference({
              countedSatang: counting.first_counted_satang,
              expectedSatang: counting.first_expected_satang,
            })
          : cashDifference(closing),
      },
  };
}

export const readShiftsInRange = (tx: ShopTransaction, shopId: string, range: ReportRange) =>
  readShifts(tx, IN_RANGE, [shopId, range.from, range.to]);

async function readShifts(
  tx: ShopTransaction,
  condition: typeof IN_RANGE | typeof BY_ID,
  values: string[],
): Promise<ShiftSummary[]> {
  const { rows } = await tx.query<ShiftRow>(shiftsSql(condition), values);
  return rows.map(summarize);
}

export function readShiftList(
  database: Database,
  shopId: string,
  query: SalesReportQuery,
): Promise<ShiftList> {
  return database.withShopSnapshot(shopId, async (tx) => {
    const { range, readAt, ...shop } = await readReportScope(tx, shopId, query);
    const today = businessDate({ at: readAt, ...shop });
    const shifts = await readShiftsInRange(tx, shopId, range);
    const { rows } = await tx.query<{ count: number; oldest: Date | null }>(
      `SELECT count(*)::int AS count, min(s.opened_at) AS oldest
       FROM pos.shifts s JOIN pos.shops shop ON shop.id = s.shop_id
       WHERE s.shop_id = $1 AND ${OPENED_ON} < $2
         AND NOT EXISTS (SELECT 1 FROM pos.shift_closings c
                         WHERE c.shop_id = $1 AND c.shift_id = s.id)`,
      [shopId, range.from],
    );
    // นาฬิกาเครื่องขายเคยตั้งผิดแล้วเจ้าของกดรับกะ ช่วงสำเร็จรูปจบที่วันนี้จึงไม่มีวันเห็นกะนี้
    const { rows: future } = await tx.query<{ count: number; first: Date | null }>(
      `SELECT count(*)::int AS count, min(s.opened_at) AS first
       FROM pos.shifts s JOIN pos.shops shop ON shop.id = s.shop_id
       WHERE s.shop_id = $1 AND ${OPENED_ON} > greatest($2::date, $3::date)`,
      [shopId, range.to, today],
    );
    return {
      ...range,
      readAt: readAt.toISOString(),
      shifts,
      openBefore: {
        count: rows[0]?.count ?? 0,
        oldestOpenedAt: rows[0]?.oldest?.toISOString() ?? null,
      },
      futureShifts: {
        count: future[0]?.count ?? 0,
        firstOpenedAt: future[0]?.first?.toISOString() ?? null,
      },
    };
  });
}

export type DocumentNo = { prefix: string; docNo: number };
type RefundRow = Pick<ShiftDetail['refunds'][number], 'id' | 'staffName' | 'approverName'> & {
  refundedAt: Date;
  slip: DocumentNo;
  receipt: DocumentNo;
  /** อยู่ใน JSON เพราะ pg ส่ง bigint มาเป็นข้อความ */
  detail: Pick<ShiftDetail['refunds'][number], 'method' | 'reason' | 'totalSatang'>;
};
type MovementRow = Pick<ShiftDetail['movements'][number], 'id' | 'staffName' | 'afterCount'> & {
  at: Date;
  detail: Pick<ShiftDetail['movements'][number], 'kind' | 'amountSatang' | 'reason' | 'note'>;
};

export const documentNo = ({ prefix, docNo }: DocumentNo) => formatDocumentNo(prefix, docNo);

export function readShiftDetail(
  database: Database,
  shopId: string,
  shiftId: string,
): Promise<ShiftDetail> {
  return database.withShopSnapshot(shopId, async (tx) => {
    const readAt = new Date().toISOString();
    const [shift] = await readShifts(tx, BY_ID, [shopId, shiftId]);
    if (!shift) throw new AppError(404, 'shift_not_found', 'ไม่พบกะนี้');
    const { rows: refunds } = await tx.query<RefundRow>(
      `SELECT r.id, r.refunded_at AS "refundedAt",
         json_build_object('method', r.method, 'reason', r.reason,
                           'totalSatang', r.total_satang) AS detail,
         st.name AS "staffName", ap.name AS "approverName",
         json_build_object('prefix', ss.prefix, 'docNo', sd.doc_no) AS slip,
         json_build_object('prefix', bs.prefix, 'docNo', bd.doc_no) AS receipt
       FROM pos.refunds r
       JOIN pos.documents sd ON sd.shop_id = $1 AND sd.refund_id = r.id
         AND sd.doc_type = 'refund_slip'
       JOIN pos.doc_series ss ON ss.shop_id = $1 AND ss.id = sd.series_id
       JOIN pos.documents bd ON bd.shop_id = $1 AND bd.order_id = r.order_id
         AND bd.doc_type IN ('receipt', 'tax_abbreviated')
       JOIN pos.doc_series bs ON bs.shop_id = $1 AND bs.id = bd.series_id
       JOIN pos.staff st ON st.shop_id = $1 AND st.id = r.staff_id
       JOIN pos.staff ap ON ap.shop_id = $1 AND ap.id = r.approved_by
       WHERE r.shop_id = $1 AND r.shift_id = $2
       ORDER BY r.refunded_at, r.id`,
      [shopId, shiftId],
    );
    const { rows: movements } = await tx.query<MovementRow>(
      `SELECT m.id, m.occurred_at AS at, st.name AS "staffName",
         json_build_object('kind', m.kind, 'amountSatang', m.amount_satang,
                           'reason', m.reason, 'note', m.note) AS detail,
         EXISTS (SELECT 1 FROM pos.audit_logs a
                 WHERE a.shop_id = $1 AND a.occurred_at = m.occurred_at AND a.entity_id = m.id
                   AND (a.after ->> 'after_count')::boolean) AS "afterCount"
       FROM pos.cash_movements m JOIN pos.staff st ON st.shop_id = $1 AND st.id = m.staff_id
       WHERE m.shop_id = $1 AND m.shift_id = $2 AND m.kind IN ('pay_in', 'pay_out')
       ORDER BY m.occurred_at, m.id`,
      [shopId, shiftId],
    );
    return {
      readAt,
      shift,
      refunds: refunds.map(({ slip, receipt, refundedAt, detail, ...refund }) => ({
        ...refund,
        ...detail,
        refundedAt: refundedAt.toISOString(),
        documentNo: documentNo(slip),
        receiptNo: documentNo(receipt),
      })),
      movements: movements.map(({ at, detail, ...movement }) => ({
        ...movement,
        ...detail,
        at: at.toISOString(),
      })),
    };
  });
}
