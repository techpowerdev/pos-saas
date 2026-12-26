import {
  formatDocumentNo,
  fromJsonNames,
  type QuarantineDetail,
  type QuarantinedItem,
  type QuarantinePage,
  type QuarantineQuery,
  quarantinedItemSchema,
} from '@pos/core';
import { AppError, type Database, type ShopTransaction } from '../platform/index.ts';

const PAGE_SIZE = 50;

/** งานที่ยังไม่จบ รวมงานที่รหัสหรือลำดับชนกัน ซึ่งยังไม่ได้ย้ายเข้า `sync_quarantine` */
const OPEN_ITEMS = `
  SELECT o.op_id AS id, o.device_id, o.device_seq, o.op_type, o.received_at,
         q.occurred_at, q.payload, q.error_code, q.error_detail
  FROM pos.sync_quarantine q JOIN pos.sync_ops o USING (shop_id, op_id)
  WHERE q.shop_id = $1 AND q.resolved_at IS NULL
  UNION ALL
  SELECT c.id, c.device_id, c.device_seq, c.op_type, c.received_at,
         c.occurred_at, c.payload, 'operation_conflict', NULL
  FROM pos.sync_conflicts c WHERE c.shop_id = $1 AND c.resolved_at IS NULL`;

/** เนื้อหางานอาจผิดรูปแบบ จึงอ่านเป็นตัวเลขเฉพาะเมื่อเป็นจำนวนเต็มที่ไม่ใหญ่เกินจริง */
const wholeNumber = (value: string) =>
  `CASE WHEN ${value} ~ '^[0-9]{1,12}$' THEN (${value})::bigint END`;
const BILL_TOTAL = `CASE WHEN i.op_type = 'order.create'
  THEN ${wholeNumber("i.payload->>'total_satang'")} END`;

/** เงินของรายการเดียว ไม่ใช่ยอดขาย จึงไม่อยู่ในยอดรวม */
const ITEM_TOTAL = `CASE WHEN i.op_type IN ('order.create', 'refund.create')
  THEN ${wholeNumber("i.payload->>'total_satang'")} END`;

const TOTALS = `
  count(*) FILTER (WHERE i.op_type = 'order.create')::int AS bill_count,
  count(*) FILTER (WHERE i.op_type <> 'order.create')::int AS other_count,
  coalesce(sum(${BILL_TOTAL}), 0)::text AS total_satang`;

const ITEM_SQL = `
  WITH i AS (${OPEN_ITEMS})
  SELECT i.id, i.op_type, i.error_code, i.error_detail, i.occurred_at, i.received_at,
         d.label AS device_label, r.name AS register_name, p.name AS staff_name,
         s.prefix, ${wholeNumber("i.payload#>>'{document,doc_no}'")}::text AS doc_no,
         (${ITEM_TOTAL})::text AS total_satang
  FROM i
  JOIN pos.devices d ON d.shop_id = $1 AND d.id = i.device_id
  JOIN pos.registers r ON r.shop_id = $1 AND r.id = d.register_id
  LEFT JOIN pos.staff p ON p.shop_id = $1
    AND p.id::text = lower(coalesce(i.payload->>'staff_id', i.payload->>'opened_by',
                                  i.payload->>'closed_by', i.payload->>'ordered_by',
                                  i.payload->>'cancelled_by'))
  LEFT JOIN pos.doc_series s ON s.shop_id = $1
    AND s.id::text = lower(i.payload#>>'{document,series_id}')`;

type ItemRow = {
  id: string;
  op_type: string;
  error_code: string;
  error_detail: string | null;
  occurred_at: Date | null;
  received_at: Date;
  device_label: string;
  register_name: string;
  staff_name: string | null;
  prefix: string | null;
  doc_no: string | null;
  total_satang: string | null;
};

const toItem = (row: ItemRow): QuarantinedItem =>
  quarantinedItemSchema.parse({
    id: row.id,
    type: row.op_type,
    errorCode: row.error_code,
    errorDetail: row.error_detail,
    deviceLabel: row.device_label,
    registerName: row.register_name,
    occurredAt: row.occurred_at?.toISOString() ?? null,
    receivedAt: row.received_at.toISOString(),
    staffName: row.staff_name,
    receiptNo: row.prefix && row.doc_no ? formatDocumentNo(row.prefix, Number(row.doc_no)) : null,
    totalSatang: row.total_satang === null ? null : Number(row.total_satang),
  });

type TotalsRow = { bill_count: number; other_count: number; total_satang: string };
const toTotals = (row: TotalsRow | undefined) => ({
  billCount: row?.bill_count ?? 0,
  otherCount: row?.other_count ?? 0,
  totalSatang: Number(row?.total_satang ?? 0),
});

/** ยอดที่ยังไม่จบของทั้งร้าน */
export async function readQuarantineTotals(tx: ShopTransaction, shopId: string) {
  const { rows } = await tx.query<TotalsRow>(`WITH i AS (${OPEN_ITEMS}) SELECT ${TOTALS} FROM i`, [
    shopId,
  ]);
  return toTotals(rows[0]);
}

/** ใหม่สุดอยู่บน ถ้าระบุเครื่องจะได้เฉพาะงานค้างของเครื่องที่ถูกถอดเครื่องนั้น */
export async function listQuarantine(
  database: Database,
  shopId: string,
  { deviceId, cursor }: QuarantineQuery,
): Promise<QuarantinePage> {
  return database.withShop(shopId, async (tx) => {
    const totals = await readQuarantineTotals(tx, shopId);
    const { rows: devices } = await tx.query<
      TotalsRow & { device_id: string; label: string; last_id: string }
    >(
      `WITH i AS (${OPEN_ITEMS})
       SELECT i.device_id, d.label, ${TOTALS},
              (array_agg(i.id ORDER BY i.received_at DESC, i.id DESC))[1] AS last_id
       FROM i JOIN pos.devices d ON d.shop_id = $1 AND d.id = i.device_id
       WHERE i.error_code = 'device_revoked'
       GROUP BY i.device_id, d.label ORDER BY max(i.received_at) DESC`,
      [shopId],
    );
    // รายการสุดท้ายของหน้าก่อนอาจถูกจัดการไปแล้ว จึงหาตำแหน่งจากตารางต้นทาง
    const { rows } = await tx.query<ItemRow>(
      `${ITEM_SQL}
       WHERE CASE WHEN $2::uuid IS NULL THEN i.error_code <> 'device_revoked'
                  ELSE i.error_code = 'device_revoked' AND i.device_id = $2 END
         AND ($3::uuid IS NULL OR (i.received_at, i.id) < (
           SELECT received_at, op_id FROM pos.sync_ops WHERE shop_id = $1 AND op_id = $3
           UNION ALL
           SELECT received_at, id FROM pos.sync_conflicts WHERE shop_id = $1 AND id = $3
           LIMIT 1))
       ORDER BY i.received_at DESC, i.id DESC LIMIT $4`,
      [shopId, deviceId ?? null, cursor ?? null, PAGE_SIZE + 1],
    );
    const items = rows.slice(0, PAGE_SIZE).map(toItem);
    return {
      ...totals,
      revokedDevices: devices.map((row) => ({
        deviceId: row.device_id,
        label: row.label,
        ...toTotals(row),
        lastId: row.last_id,
      })),
      items,
      nextCursor: rows.length > PAGE_SIZE ? (items.at(-1)?.id ?? null) : null,
    };
  });
}

export async function readItem(
  tx: ShopTransaction,
  shopId: string,
  id: string,
): Promise<QuarantinedItem | null> {
  const { rows } = await tx.query<ItemRow>(`${ITEM_SQL} WHERE i.id = $2`, [shopId, id]);
  return rows[0] ? toItem(rows[0]) : null;
}

export async function readDetail(
  database: Database,
  shopId: string,
  id: string,
): Promise<QuarantineDetail> {
  return database.withShop(shopId, async (tx) => {
    const item = await readItem(tx, shopId, id);
    if (!item) throw new AppError(404, 'quarantine_not_found', 'ไม่พบรายการนี้ อาจมีคนจัดการไปแล้ว');
    // เทียบเป็นข้อความ เพราะเนื้อหาที่ผิดรูปแบบแปลงเป็นรหัสไม่ได้
    const { rows } = await tx.query<{ payload: unknown; existing_sold_at: Date | null }>(
      `WITH i AS (${OPEN_ITEMS})
       SELECT i.payload,
         (SELECT coalesce(r.refunded_at, o.sold_at) FROM pos.documents x
          JOIN pos.orders o ON o.shop_id = $1 AND o.id = x.order_id
          LEFT JOIN pos.refunds r ON r.shop_id = $1 AND r.id = x.refund_id
          JOIN pos.doc_series s ON s.shop_id = $1 AND s.id = x.series_id
          WHERE x.shop_id = $1 AND i.error_code = 'already_exists'
            AND s.id::text = lower(i.payload#>>'{document,series_id}')
            AND x.doc_no = ${wholeNumber("i.payload#>>'{document,doc_no}'")}
          LIMIT 1) AS existing_sold_at
       FROM i WHERE i.id = $2`,
      [shopId, id],
    );
    return {
      item,
      payload: fromJsonNames(rows[0]?.payload ?? null),
      existingSoldAt: rows[0]?.existing_sold_at?.toISOString() ?? null,
    };
  });
}

/** งานของเครื่องนี้ที่เจ้าของยังไม่ได้จัดการ ให้เครื่องแสดงจำนวน */
export async function countQuarantined(
  tx: ShopTransaction,
  { shopId, deviceId }: { shopId: string; deviceId: string },
): Promise<number> {
  const { rows } = await tx.query<{ count: number }>(
    `SELECT ((SELECT count(*) FROM pos.sync_quarantine q JOIN pos.sync_ops o USING (shop_id, op_id)
              WHERE q.shop_id = $1 AND q.resolved_at IS NULL AND o.device_id = $2)
           + (SELECT count(*) FROM pos.sync_conflicts
              WHERE shop_id = $1 AND device_id = $2 AND resolved_at IS NULL))::int AS count`,
    [shopId, deviceId],
  );
  return rows[0]?.count ?? 0;
}
