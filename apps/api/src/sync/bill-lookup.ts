import { formatDocumentNo, fromJsonNames, type ServerBill, serverBillSchema } from '@pos/core';
import { AppError, type Database } from '../platform/index.ts';

type RefundRow = Omit<ServerBill['refunds'][number], 'documentNo'> & {
  prefix: string;
  docNo: number;
};
type Row = Omit<ServerBill, 'documentNo' | 'refunds' | 'serverTime'> & {
  docNo: number;
  serverTime: Date;
  refunds: RefundRow[];
};

/** บิลของร้านนี้จากเครื่องไหนก็ได้ พร้อมใบคืนที่รับแล้ว อ่านในคำสั่งเดียวจึงเป็นภาพ ณ เวลาเดียวกัน */
export async function lookUpBill(
  database: Database,
  shopId: string,
  receiptNo: string,
): Promise<ServerBill> {
  const dash = receiptNo.lastIndexOf('-');
  const prefix = receiptNo.slice(0, dash);
  const { rows } = await database.withShop(shopId, (tx) =>
    tx.query<Row>(
      `SELECT now() AS "serverTime", d.doc_no AS "docNo", o.id AS "orderId", seller.name AS "sellerName",
         EXISTS (SELECT 1 FROM pos.documents WHERE shop_id = $1 AND order_id = o.id
                 AND doc_type IN ('tax_abbreviated', 'tax_full')) AS "isTaxInvoice",
         json_build_object('deviceId', o.device_id, 'registerName', g.name,
                           'lastSeenAt', v.last_seen_at) AS "soldBy",
         json_build_object(
           'soldAt', o.sold_at, 'queueNo', o.queue_no,
           'table', CASE WHEN o.table_id IS NOT NULL
                    THEN json_build_object('id', o.table_id, 'name', o.table_name) END,
           'calcVersion', o.calc_version,
           'totalSatang', o.total_satang, 'billDiscountSatang', o.bill_discount_satang,
           'serviceChargeSatang', o.service_charge_satang,
           'lines', (SELECT json_agg(json_build_object(
                'productId', i.product_id, 'name', i.name, 'sellBy', i.sell_by,
                'unitName', i.unit_name, 'modifiers', i.modifiers, 'trackStock', i.track_stock,
                'unitPriceSatang', i.unit_price_satang, 'modifiersSatang', i.modifiers_satang,
                'qtyMilli', i.qty_milli, 'taxCategory', i.tax_category,
                'grossSatang', i.gross_satang, 'lineDiscountSatang', i.line_discount_satang,
                'billDiscountSatang', i.bill_discount_satang,
                'serviceChargeSatang', i.service_charge_satang,
                'netSatang', i.net_satang) ORDER BY i.line_no)
              FROM pos.order_items i WHERE i.shop_id = $1 AND i.order_id = o.id),
           'payments', (SELECT coalesce(json_agg(json_build_object(
                'method', p.method, 'amountSatang', p.amount_satang) ORDER BY p.seq), '[]')
              FROM pos.payments p WHERE p.shop_id = $1 AND p.order_id = o.id)) AS "order",
         (SELECT coalesce(json_agg(json_build_object(
              'id', r.id, 'prefix', rs.prefix, 'docNo', rd.doc_no, 'refundedAt', r.refunded_at,
              'method', r.method, 'reason', r.reason, 'totalSatang', r.total_satang,
              'staffName', st.name, 'approverName', ap.name,
              'lines', (SELECT json_agg(json_build_object(
                   'lineNo', b.line_no, 'qtyMilli', b.qty_milli, 'netSatang', b.net_satang)
                   ORDER BY b.line_no)
                 FROM pos.refund_items b WHERE b.shop_id = $1 AND b.refund_id = r.id))
              ORDER BY r.refunded_at, r.id), '[]')
          FROM pos.refunds r
          JOIN pos.documents rd ON rd.shop_id = $1 AND rd.refund_id = r.id
            AND rd.doc_type = 'refund_slip'
          JOIN pos.doc_series rs ON rs.shop_id = $1 AND rs.id = rd.series_id
          JOIN pos.staff st ON st.shop_id = $1 AND st.id = r.staff_id
          JOIN pos.staff ap ON ap.shop_id = $1 AND ap.id = r.approved_by
          WHERE r.shop_id = $1 AND r.order_id = o.id) AS refunds
       FROM pos.doc_series s
       JOIN pos.documents d ON d.shop_id = $1 AND d.series_id = s.id AND d.doc_no = $3
         AND d.doc_type IN ('receipt', 'tax_abbreviated')
       JOIN pos.orders o ON o.shop_id = $1 AND o.id = d.order_id
       JOIN pos.staff seller ON seller.shop_id = $1 AND seller.id = o.staff_id
       JOIN pos.registers g ON g.shop_id = $1 AND g.id = o.register_id
       JOIN pos.devices v ON v.shop_id = $1 AND v.id = o.device_id
       WHERE s.shop_id = $1 AND s.prefix = $2`,
      [shopId, prefix, Number(receiptNo.slice(dash + 1))],
    ),
  );
  if (!rows[0]) throw new AppError(404, 'bill_not_found', 'ไม่พบบิลเลขนี้ในร้าน');
  const { docNo: billNo, ...bill } = rows[0];
  const lines = bill.order.lines.map((line) => ({
    ...line,
    // ตัวเลือกเก็บด้วยชื่อช่องแบบฐานข้อมูล
    modifiers: fromJsonNames(line.modifiers),
  }));
  return serverBillSchema.parse({
    ...bill,
    order: { ...bill.order, lines },
    // เลขที่พิมพ์มาอาจมีศูนย์นำเกิน ใบคืนต้องอ้างเลขเดียวกับใบเสร็จ
    documentNo: formatDocumentNo(prefix, billNo),
    serverTime: bill.serverTime.toISOString(),
    refunds: bill.refunds.map(({ prefix: slipPrefix, docNo, ...refund }) => ({
      ...refund,
      documentNo: formatDocumentNo(slipPrefix, docNo),
    })),
  });
}
