import { useCallback } from 'react';
import { readBill, readBills } from './bills.ts';
import type { DeviceDatabase } from './database.ts';
import { useLiveRead } from './use-live-read.ts';

/** รายการเดิมยังอยู่ระหว่างอ่านชุดใหม่ จอจึงไม่กระพริบ */
export function useBills(database: DeviceDatabase, limit: number, search: string) {
  const read = useCallback(
    async () => ({ search, ...(await readBills(database, { limit, search })) }),
    [database, limit, search],
  );
  return useLiveRead(read);
}

/** บิลหนึ่งใบพร้อมใบคืนล่าสุด ใช้ `key` แยกแต่ละบิล */
export function useBill(database: DeviceDatabase, orderId: string) {
  const read = useCallback(() => readBill(database, orderId), [database, orderId]);
  return useLiveRead(read);
}
