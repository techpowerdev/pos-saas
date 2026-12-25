import type { ShiftOpen } from '@pos/core';
import type { DeviceDatabase, OpenShift } from './database.ts';
import { withLocalErrors } from './local-error.ts';
import { addOperations } from './operations.ts';

/** `null` คือยังไม่เปิดกะ จึงยังขายไม่ได้ */
export function readShift(database: DeviceDatabase): Promise<OpenShift | null> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, async () => {
      await database.requireDevice();
      return (await database.readState('shift')) ?? null;
    }),
  );
}

/**
 * เปิดกะพร้อมบันทึกงาน `shift.open` ในครั้งเดียว บิลจึงอยู่หลังกะในลำดับงานเสมอ (ADR B5-01)
 * ถ้ามีกะเปิดอยู่แล้วได้กะเดิม จึงสั่งซ้ำได้เมื่อไม่แน่ใจว่าสำเร็จ
 */
export function openShift(database: DeviceDatabase, values: ShiftOpen): Promise<OpenShift> {
  const { openedBy, openedAt, openingFloatSatang } = values;
  const payload = { openedBy, openedAt, openingFloatSatang };
  return withLocalErrors(() =>
    database.transaction('rw', database.state, database.operations, async () => {
      await database.requireSaleTab();
      const current = await database.readState('shift');
      if (current) return current;
      const shift = { id: crypto.randomUUID(), ...payload };
      await addOperations(database, [
        {
          opId: crypto.randomUUID(),
          type: 'shift.open',
          entityId: shift.id,
          occurredAt: openedAt,
          payload,
        },
      ]);
      await database.writeState('shift', shift);
      return shift;
    }),
  );
}
