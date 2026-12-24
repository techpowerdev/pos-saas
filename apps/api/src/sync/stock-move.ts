import { stockMoveSchema } from '@pos/core';
import { recordStockMove } from '../catalog/index.ts';
import { defineHandler, Rejected } from './handler.ts';
import { requireRecentTimes } from './time.ts';

/** รับเข้า ของเสีย ใช้เอง หรือนับใหม่จากเครื่อง หนึ่งงานคือหนึ่งสินค้า */
export const moveStock = defineHandler(stockMoveSchema, async (tx, sender, operation) => {
  const { entityId: id, occurredAt, payload: move } = operation;
  const { shopId, deviceId, registerId } = sender;
  await requireRecentTimes(tx, [occurredAt]);
  const { rows } = await tx.query<{ branch_id: string }>(
    'SELECT branch_id FROM pos.registers WHERE id = $1',
    [registerId],
  );
  const branchId = rows[0]?.branch_id;
  if (!branchId) throw new Error('ไม่พบจุดคิดเงินของเครื่อง');
  const result = await recordStockMove(tx, { id, shopId, deviceId, branchId, occurredAt, move });
  if ('missing' in result) throw new Rejected('missing_reference', result.missing);
});
