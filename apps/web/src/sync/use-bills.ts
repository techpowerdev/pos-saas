import type { ServerBill } from '@pos/core';
import { useCallback, useEffect, useState } from 'react';
import { type BillLookup, lookUpBill } from './bill-lookup.ts';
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

/** ถามเซิร์ฟเวอร์หนึ่งครั้งต่อเลข ใช้ `key` แยกแต่ละเลข */
export function useBillLookup(documentNo: string) {
  const [lookup, setLookup] = useState<BillLookup | { name: 'loading' }>({ name: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` คือการกดลองใหม่
  useEffect(() => {
    let isStale = false;
    lookUpBill(documentNo).then((result) => {
      if (!isStale) setLookup(result);
    });
    return () => {
      isStale = true;
    };
  }, [documentNo, attempt]);
  const retry = useCallback(() => {
    setLookup({ name: 'loading' });
    setAttempt((count) => count + 1);
  }, []);
  return { lookup, retry };
}

/** บิลหนึ่งใบพร้อมใบคืนล่าสุด ใช้ `key` แยกแต่ละบิล */
export function useBill(database: DeviceDatabase, orderId: string, server: ServerBill | null) {
  const read = useCallback(() => readBill(database, orderId, server), [database, orderId, server]);
  return useLiveRead(read);
}
