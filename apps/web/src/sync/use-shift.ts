import { liveQuery } from 'dexie';
import { useEffect, useState } from 'react';
import type { DeviceDatabase, OpenShift } from './database.ts';
import { hasShiftProblem, readShift } from './shift.ts';
import { readIsOrderOnly } from './stations.ts';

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

/** เครื่องนี้รับออเดอร์อย่างเดียว จึงไม่มีหน้ารับเงินและกะ */
export const useIsOrderOnly = (database: DeviceDatabase | null): boolean =>
  useLive(database, readIsOrderOnly, false);

/** บิลในกะที่เปิดอยู่จะถูกกัก ควรปิดกะแล้วเปิดใหม่ */
export const useShiftProblem = (database: DeviceDatabase): boolean =>
  useLive(database, hasShiftProblem, false);
