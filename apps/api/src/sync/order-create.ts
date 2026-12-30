import { type OrderCreate, orderCreateSchema, toJsonNames } from '@pos/core';
import type { ShopTransaction } from '../platform/index.ts';
import { defineHandler, type ReceivedOperation, type Sender } from './handler.ts';
import { rebuildLostProducts } from './lost-products.ts';
import { requireAmounts, requireContext, requireDocument } from './order-check.ts';
import { auditDiscount } from './order-discount.ts';
import { auditWaivedServiceCharge } from './order-service-charge.ts';
import { requireUnpaidItems, settleItems } from './order-ticket.ts';
import { requireRecentTimes } from './time.ts';

/** ปิดบิล: บันทึกบิล รายการ การรับเงิน เอกสาร และตัดสต๊อก */
export const createOrder = defineHandler(orderCreateSchema, async (tx, sender, operation) => {
  const { entityId: orderId, payload: order } = operation;
  const { shopId } = sender;
  requireAmounts(order);
  requireDocument(operation, order.document, order.soldAt);
  await requireRecentTimes(tx, operation, {
    soldAt: order.soldAt,
    'document.issuedAt': order.document.issuedAt,
    ...Object.fromEntries(
      order.payments.map((payment, index) => [`payments.${index}.paidAt`, payment.paidAt]),
    ),
  });
  const branchId = await requireContext(tx, sender, operation);
  // ล็อกโต๊ะก่อนยอดสต๊อกเสมอ สองบิลจึงไม่รอกันเอง
  const ticket = await requireUnpaidItems(tx, sender, operation);

  await insertOrder(tx, sender, branchId, operation);
  await rebuildLostProducts(tx, sender, operation);
  await insertItems(tx, shopId, orderId, order);
  await insertPayments(tx, shopId, orderId, order);
  await insertDocument(tx, shopId, orderId, order);
  await cutStock(tx, shopId, orderId, branchId);
  await auditDiscount(tx, sender, orderId, order);
  await auditWaivedServiceCharge(tx, sender, orderId, order);
  if (ticket) await settleItems(tx, sender, orderId, ticket);
});

async function insertOrder(
  tx: ShopTransaction,
  sender: Sender,
  branchId: string,
  { entityId, payload: order, payloadHash }: ReceivedOperation<OrderCreate>,
): Promise<void> {
  await tx.query(
    `INSERT INTO pos.orders
       (shop_id, id, branch_id, register_id, device_id, shift_id, staff_id, channel, queue_no,
        sold_at, business_date, items_satang, bill_discount_satang, service_charge_bp,
        service_charge_satang, total_satang, vat_rate_bp, vatable_gross_satang, exempt_satang,
        vat_satang, discount_approved_by, note, line_count, calc_version, payload_hash,
        table_id, table_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18,
             $19, $20, $21, $22, $23, $24, $25, $26, $27)`,
    [
      sender.shopId,
      entityId,
      branchId,
      sender.registerId,
      sender.deviceId,
      order.shiftId,
      order.staffId,
      order.channel,
      order.queueNo,
      order.soldAt,
      order.businessDate,
      order.itemsSatang,
      order.billDiscountSatang,
      order.serviceChargeBp,
      order.serviceChargeSatang,
      order.totalSatang,
      order.vatRateBp,
      order.vatableGrossSatang,
      order.exemptSatang,
      order.vatSatang,
      order.discountApprovedBy,
      order.note,
      order.lines.length,
      order.calcVersion,
      payloadHash,
      order.table?.id ?? null,
      order.table?.name ?? null,
    ],
  );
}

/** ต้นทุนมาจากค่าล่าสุดที่เริ่มใช้ก่อนเวลาขาย เครื่องไม่เห็นต้นทุนจึงส่งมาไม่ได้ */
async function insertItems(
  tx: ShopTransaction,
  shopId: string,
  orderId: string,
  order: OrderCreate,
): Promise<void> {
  const lines = order.lines.map((line, index) => ({ ...line, lineNo: index + 1 }));
  await tx.query(
    `INSERT INTO pos.order_items
       (shop_id, order_id, line_no, product_id, name, sell_by, unit_name, modifiers,
        unit_price_satang, modifiers_satang, qty_milli, gross_satang, line_discount_satang,
        bill_discount_satang, service_charge_satang, net_satang, tax_category, track_stock,
        unit_cost_satang)
     SELECT $1, $2, line_no, product_id, name, sell_by, unit_name, modifiers,
            unit_price_satang, modifiers_satang, qty_milli, gross_satang, line_discount_satang,
            bill_discount_satang, service_charge_satang, net_satang, tax_category, track_stock,
            (SELECT c.cost_satang FROM pos.product_costs c
             WHERE c.shop_id = $1 AND c.product_id = line.product_id AND c.effective_from <= $4
             ORDER BY c.effective_from DESC LIMIT 1)
     FROM jsonb_to_recordset($3) AS line (
       line_no integer, product_id uuid, name text, sell_by text, unit_name text, modifiers jsonb,
       unit_price_satang bigint, modifiers_satang bigint, qty_milli bigint, gross_satang bigint,
       line_discount_satang bigint, bill_discount_satang bigint, service_charge_satang bigint,
       net_satang bigint, tax_category text, track_stock boolean)`,
    [shopId, orderId, JSON.stringify(toJsonNames(lines)), order.soldAt],
  );
}

async function insertPayments(
  tx: ShopTransaction,
  shopId: string,
  orderId: string,
  order: OrderCreate,
): Promise<void> {
  if (order.payments.length === 0) return;
  const payments = order.payments.map((payment, index) => ({ ...payment, seq: index + 1 }));
  await tx.query(
    `INSERT INTO pos.payments
       (shop_id, order_id, seq, method, amount_satang, tendered_satang, confirmed_by,
        external_ref, paid_at)
     SELECT $1, $2, seq, method, amount_satang, tendered_satang, confirmed_by, external_ref, paid_at
     FROM jsonb_to_recordset($3) AS payment (
       seq integer, method text, amount_satang bigint, tendered_satang bigint, confirmed_by text,
       external_ref text, paid_at timestamptz)`,
    [shopId, orderId, JSON.stringify(toJsonNames(payments))],
  );
}

async function insertDocument(
  tx: ShopTransaction,
  shopId: string,
  orderId: string,
  { document, businessDate }: OrderCreate,
): Promise<void> {
  await tx.query(
    `INSERT INTO pos.documents
       (shop_id, id, series_id, doc_no, doc_type, order_id, tax_profile_id, rd_machine_code,
        issued_at, business_date, shop_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      shopId,
      document.id,
      document.seriesId,
      document.docNo,
      document.docType,
      orderId,
      document.taxProfileId,
      document.rdMachineCode,
      document.issuedAt,
      businessDate,
      document.shopName,
    ],
  );
}

async function cutStock(
  tx: ShopTransaction,
  shopId: string,
  orderId: string,
  branchId: string,
): Promise<void> {
  // เรียงตามสินค้า เพื่อให้สองเครื่องที่ขายสินค้าชุดเดียวกันล็อกยอดคงเหลือตามลำดับเดียวกัน
  await tx.query(
    `INSERT INTO pos.stock_movements
       (shop_id, id, branch_id, product_id, delta_milli, reason, source_id, source_line,
        unit_cost_satang, staff_id, occurred_at)
     SELECT i.shop_id, uuidv7(), $3, i.product_id, -i.qty_milli, 'sale', i.order_id, i.line_no,
            i.unit_cost_satang, o.staff_id, o.sold_at
     FROM pos.order_items i JOIN pos.orders o ON o.shop_id = i.shop_id AND o.id = i.order_id
     WHERE i.shop_id = $1 AND i.order_id = $2 AND i.track_stock
     ORDER BY i.product_id, i.line_no`,
    [shopId, orderId, branchId],
  );
}
