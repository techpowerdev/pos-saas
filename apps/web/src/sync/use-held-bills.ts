import { liveQuery } from 'dexie';
import { useEffect, useState } from 'react';
import type { DeviceDatabase, HeldBill } from './database.ts';
import { readHeldBills } from './held-bills.ts';

/** บิลที่พักซึ่งปรับเองเมื่อพัก เรียก หรือลบ `null` คือยังอ่านไม่เสร็จหรืออ่านไม่ได้ */
export function useHeldBills(database: DeviceDatabase | null): readonly HeldBill[] | null {
  const [bills, setBills] = useState<readonly HeldBill[] | null>(null);
  useEffect(() => {
    setBills(null);
    if (!database) return;
    // ต้องเป็น async ไม่งั้น Dexie ตามคำสั่ง await ข้างในไม่ได้ และปิด transaction ก่อนอ่านเสร็จ
    const watching = liveQuery(async () => readHeldBills(database)).subscribe({
      next: setBills,
      error: () => setBills(null),
    });
    return () => watching.unsubscribe();
  }, [database]);
  return bills;
}
