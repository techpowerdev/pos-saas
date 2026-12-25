import { liveQuery } from 'dexie';
import { useEffect, useState } from 'react';
import { type CashMovement, readCashMovements } from './cash-movements.ts';
import type { DeviceDatabase, OpenShift } from './database.ts';
import { hasShiftProblem, readShift } from './shift.ts';

/** ค่าที่อ่านใหม่เองเมื่อข้อมูลในเครื่องเปลี่ยน ได้ `empty` ระหว่างอ่านหรืออ่านไม่ได้ */
function useLive<T>(
  database: DeviceDatabase | null,
  read: (database: DeviceDatabase) => Promise<T>,
  empty: T,
): T {
  const [value, setValue] = useState(empty);
  useEffect(() => {
    setValue(empty);
    if (!database) return;
    // ต้องเป็น async ไม่งั้น Dexie ปิด transaction ก่อนอ่านเสร็จ
    const watching = liveQuery(async () => read(database)).subscribe({
      next: setValue,
      error: () => setValue(empty),
    });
    return () => watching.unsubscribe();
  }, [database, read, empty]);
  return value;
}

export const useOpenShift = (database: DeviceDatabase | null): OpenShift | null =>
  useLive(database, readShift, null);

const NO_MOVEMENTS: CashMovement[] = [];

/** เงินเข้า-ออกในกะที่เปิดอยู่ เรียงจากใหม่สุด */
export const useCashMovements = (database: DeviceDatabase): CashMovement[] =>
  useLive(database, readCashMovements, NO_MOVEMENTS);

/** บิลในกะที่เปิดอยู่จะถูกกัก ควรปิดกะแล้วเปิดใหม่ */
export const useShiftProblem = (database: DeviceDatabase): boolean =>
  useLive(database, hasShiftProblem, false);
