import { formatDocumentNo, type OrderCreate, serviceChargeOf } from '@pos/core';
import { audit } from '../account/index.ts';
import type { ShopTransaction } from '../platform/index.ts';
import type { Sender } from './handler.ts';

/** คนขายไม่คิดค่าบริการได้เอง เจ้าของจึงต้องเห็นทุกครั้งพร้อมยอดที่ไม่ได้เก็บ (ADR R5-01) */
export async function auditWaivedServiceCharge(
  tx: ShopTransaction,
  { shopId, deviceId }: Sender,
  orderId: string,
  order: OrderCreate,
): Promise<void> {
  const { waivedServiceChargeBp: waivedBp, table, document } = order;
  if (waivedBp === undefined || !table) return;
  const { rows } = await tx.query<{ prefix: string }>(
    'SELECT prefix FROM pos.doc_series WHERE shop_id = $1 AND id = $2',
    [shopId, document.seriesId],
  );
  const [series] = rows;
  if (!series) throw new Error('ไม่พบชุดเลขของบิลที่ตรวจแล้ว');
  await audit(tx, {
    shopId,
    deviceId,
    staffId: order.staffId,
    action: 'order.waive_service_charge',
    entity: 'order',
    entityId: orderId,
    after: {
      receipt_no: formatDocumentNo(series.prefix, document.docNo),
      table_name: table.name,
      service_charge_bp: waivedBp,
      service_charge_satang: serviceChargeOf(order, waivedBp),
    },
    occurredAt: order.soldAt,
  });
}
