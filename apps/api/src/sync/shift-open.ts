import { shiftOpenSchema } from '@pos/core';
import { audit } from '../account/index.ts';
import { defineHandler } from './handler.ts';
import { requireRecentTimes } from './time.ts';

export const openShift = defineHandler(shiftOpenSchema, async (tx, sender, operation) => {
  const { payload } = operation;
  await requireRecentTimes(tx, operation, { openedAt: payload.openedAt });
  await tx.query(
    `INSERT INTO pos.shifts
       (shop_id, id, register_id, device_id, opened_by, opened_at, opening_float_satang)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      sender.shopId,
      operation.entityId,
      sender.registerId,
      sender.deviceId,
      payload.openedBy,
      payload.openedAt,
      payload.openingFloatSatang,
    ],
  );
  await audit(tx, {
    shopId: sender.shopId,
    deviceId: sender.deviceId,
    staffId: payload.openedBy,
    action: 'shift.open',
    entity: 'shift',
    entityId: operation.entityId,
    after: { opening_float_satang: payload.openingFloatSatang },
    occurredAt: payload.openedAt,
  });
});
