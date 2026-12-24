import { stockMoveSchema } from '@pos/core';
import { recordStockMove } from '../catalog/index.ts';
import { defineHandler, Rejected } from './handler.ts';
import { requireRecentTimes } from './time.ts';

/** รับเข้า ของเสีย ใช้เอง หรือนับใหม่จากเครื่อง หนึ่งงานคือหนึ่งสินค้า */
export const moveStock = defineHandler(stockMoveSchema, async (tx, sender, operation) => {
  const { opId, entityId: id, occurredAt: claimedAt, payload: move, waived } = operation;
  const { shopId, deviceId, registerId } = sender;
  await requireRecentTimes(tx, operation, { occurredAt: claimedAt });
  // การนับเทียบเวลากับรายการอื่น เวลาจากนาฬิกาที่ผิดจึงใช้เวลาที่เซิร์ฟเวอร์ได้รับแทน
  const { rows } = await tx.query<{ branch_id: string; at: Date }>(
    `SELECT r.branch_id,
       CASE WHEN $3 THEN o.received_at ELSE least(o.received_at, $4::timestamptz) END AS at
     FROM pos.registers r, pos.sync_ops o WHERE r.id = $1 AND o.op_id = $2`,
    [registerId, opId, waived.includes('wrong_time'), claimedAt],
  );
  const row = rows[0];
  if (!row) throw new Error('ไม่พบจุดคิดเงินของเครื่อง');
  const occurredAt = row.at.toISOString();
  const { branch_id: branchId } = row;
  const result = await recordStockMove(tx, { id, shopId, deviceId, branchId, occurredAt, move });
  if ('missing' in result) throw new Rejected('missing_reference', result.missing);
});
