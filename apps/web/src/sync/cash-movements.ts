import { type CashMove, cashMoveSchema } from '@pos/core';
import { type CashMoveRequest, newCashMove } from './cash-move.ts';
import type { DeviceDatabase, Operation } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';
import { addOperations } from './operations.ts';
import { nameOf, openShiftSeq } from './shift.ts';

export type CashMovement = Omit<CashMove, 'shiftId' | 'staffId'> & {
  opId: string;
  /** แบบ ISO 8601 */
  at: string;
  /** `null` เมื่อไม่มีชื่อในเครื่องแล้ว */
  byName: string | null;
};

/** `null` คือเป็นของกะอื่น รายการที่อ่านไม่ได้ทำให้ยอดผิด จึงหยุดแทนการเดา */
export async function readMovement(
  database: DeviceDatabase,
  { opId, occurredAt, payload }: Operation,
  ofShiftId: string,
): Promise<CashMovement | null> {
  const { data, error } = cashMoveSchema.safeParse(payload);
  if (!data) throw new LocalError('invalid_data', { cause: error });
  const { shiftId, staffId, ...movement } = data;
  if (shiftId !== ofShiftId) return null;
  return { ...movement, opId, at: occurredAt, byName: await nameOf(database, staffId) };
}

/** รายการในกะที่เปิดอยู่ เรียงจากใหม่สุด */
export function readCashMovements(database: DeviceDatabase): Promise<CashMovement[]> {
  const { state, operations, staff } = database;
  return withLocalErrors(() =>
    database.transaction('r', [state, operations, staff], async () => {
      await database.requireDevice();
      const shift = await database.readState('shift');
      if (!shift) return [];
      const rows = await operations
        .where('seq')
        .above(await openShiftSeq(database, shift.id))
        .filter(({ type }) => type === 'cash.move')
        .reverse()
        .toArray();
      const movements: CashMovement[] = [];
      for (const row of rows) {
        const movement = await readMovement(database, row, shift.id);
        if (movement) movements.push(movement);
      }
      return movements;
    }),
  );
}

export function hasCashMovement(database: DeviceDatabase, opId: string): Promise<boolean> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, database.operations, async () => {
      await database.requireDevice();
      return (await database.operations.get({ opId })) !== undefined;
    }),
  );
}

/**
 * บันทึกเงินเข้าหรือออกในกะที่จอแสดง บอกว่าบันทึกแล้วได้หลังฟังก์ชันนี้สำเร็จเท่านั้น
 * สั่งซ้ำด้วยคำขอเดิมได้รายการเดียว แม้กะปิดไปแล้ว
 */
export function recordCashMovement(
  database: DeviceDatabase,
  request: CashMoveRequest,
): Promise<void> {
  const { state, operations } = database;
  return withLocalErrors(() =>
    database.transaction('rw', state, operations, async () => {
      await database.requireSaleTab();
      if (await operations.get({ opId: request.opId })) return;
      const shift = await database.readState('shift');
      if (shift?.id !== request.shiftId) throw new LocalError('no_shift');
      // คนขายเห็นยอดที่ควรมีแล้ว เจ้าของจึงต้องรู้ว่ารายการนี้มาทีหลัง
      const afterCount = (await database.readState('shiftCount'))?.shiftId === shift.id;
      const operation = newCashMove(request, afterCount);
      const { success, error } = cashMoveSchema.safeParse(operation.payload);
      if (!success) throw new LocalError('invalid_data', { cause: error });
      await addOperations(database, [operation]);
    }),
  );
}
