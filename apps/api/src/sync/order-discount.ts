import { exceedsDiscountCap, type OrderCreate } from '@pos/core';
import { audit, readShopSettings } from '../account/index.ts';
import type { ShopTransaction } from '../platform/index.ts';
import type { Sender } from './handler.ts';
import { receiptNo } from './receipt-no.ts';

type Context = {
  settings: unknown;
  seller_is_owner: boolean;
  approver_is_owner: boolean;
  prefix: string;
};

/**
 * เขียนประวัติของบิลที่มีส่วนลด เรียกหลังตรวจยอดกับสูตรกลางแล้ว
 * ลดเกินเพดานโดยไม่มีเจ้าของอนุมัติก็ยังรับบิล เพราะร้านเก็บเงินไปแล้ว (ADR D4-02)
 */
export async function auditDiscount(
  tx: ShopTransaction,
  { shopId, deviceId }: Sender,
  orderId: string,
  order: OrderCreate,
): Promise<void> {
  const discountSatang = order.lines.reduce(
    (total, line) => total + line.lineDiscountSatang,
    order.billDiscountSatang,
  );
  if (discountSatang === 0) return;

  const { rows } = await tx.query<Context>(
    `SELECT s.settings, d.prefix,
       EXISTS (SELECT 1 FROM pos.staff
               WHERE shop_id = s.id AND id = $3 AND role = 'owner') AS seller_is_owner,
       EXISTS (SELECT 1 FROM pos.staff
               WHERE shop_id = s.id AND id = $4 AND role = 'owner') AS approver_is_owner
     FROM pos.shops s JOIN pos.doc_series d ON d.shop_id = s.id AND d.id = $2
     WHERE s.id = $1`,
    [shopId, order.document.seriesId, order.staffId, order.discountApprovedBy],
  );
  const context = rows[0];
  if (!context) throw new Error('ไม่พบร้านหรือชุดเลขของบิลที่ตรวจแล้ว');
  const { discountCapBp } = readShopSettings(context.settings);
  await audit(tx, {
    shopId,
    deviceId,
    staffId: order.staffId,
    approvedBy: context.approver_is_owner ? order.discountApprovedBy : null,
    action: 'order.discount',
    entity: 'order',
    entityId: orderId,
    after: {
      receipt_no: receiptNo(context.prefix, order.document.docNo),
      discount_satang: discountSatang,
      // เพดานตอนรับบิล เจ้าของอาจเปลี่ยนทีหลัง
      cap_bp: discountCapBp,
      needs_approval: !context.seller_is_owner && exceedsDiscountCap(order, discountCapBp),
    },
    occurredAt: order.soldAt,
  });
}
