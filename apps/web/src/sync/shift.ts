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

/** `null` เมื่อไม่มีชื่อในเครื่องแล้ว */
export async function nameOf(database: DeviceDatabase, staffId: string): Promise<string | null> {
  return (await database.staff.get(staffId))?.name ?? null;
}

/** ลำดับของงานเปิดกะ งานของกะอยู่หลังลำดับนี้ทั้งหมด หาไม่เจอได้ 0 คือต้องดูทุกงาน */
export async function openShiftSeq(database: DeviceDatabase, shiftId: string): Promise<number> {
  const opened = await database.operations
    .where('entityId')
    .equals(shiftId)
    .filter(({ type }) => type === 'shift.open')
    .first();
  return opened?.seq ?? 0;
}

/**
 * งานตั้งแต่ลำดับนี้ยังต้องใช้คิดยอด (ADR D2-01) คือของกะที่เปิดอยู่
 * หรือของกะที่เพิ่งปิด ซึ่งยังเปิดดูสรุปได้จนกว่าจะเปิดกะใหม่
 */
export async function reportedShiftSeq(database: DeviceDatabase): Promise<number> {
  const shift = await database.readState('shift');
  if (shift) return openShiftSeq(database, shift.id);
  const closed = await lastShiftClose(database);
  return closed ? openShiftSeq(database, closed.entityId) : Number.POSITIVE_INFINITY;
}

export const lastShiftClose = (database: DeviceDatabase) =>
  database.operations
    .orderBy('seq')
    .reverse()
    .filter(({ type }) => type === 'shift.close')
    .first();

/**
 * งานเปิดกะถูกกัก และบิลล่าสุดของกะที่เซิร์ฟเวอร์ตอบแล้วยังไม่ผ่าน บิลในกะนี้จึงยังไม่นับเป็นยอดขาย
 * เครื่องไม่รู้ว่าเจ้าของรับหรือปิดเรื่องไปแล้ว จึงดูจากผลของบิลแทน
 */
export function hasShiftProblem(database: DeviceDatabase): Promise<boolean> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, database.operations, async () => {
      await database.requireDevice();
      const shift = await database.readState('shift');
      if (!shift) return false;
      const seq = await openShiftSeq(database, shift.id);
      const opened = await database.operations.get(seq);
      if (opened?.result?.status !== 'quarantined') return false;
      const answered = await database.operations
        .where('seq')
        .above(seq)
        .reverse()
        .filter(({ type, result }) => type === 'order.create' && result !== undefined)
        .first();
      return answered?.result?.status !== 'applied' && answered?.result?.status !== 'duplicate';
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
