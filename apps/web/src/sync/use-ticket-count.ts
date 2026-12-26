import { useCallback } from 'react';
import type { DeviceDatabase } from './database.ts';
import { countTickets } from './tickets.ts';
import { useLiveRead } from './use-live-read.ts';

/** จำนวนโต๊ะที่ยังไม่คิดเงิน ได้ 0 เมื่อยังอ่านไม่เสร็จหรืออ่านไม่ได้ */
export function useTicketCount(database: DeviceDatabase | null): number {
  const read = useCallback(async () => (database ? countTickets(database) : 0), [database]);
  const { result } = useLiveRead(read);
  return typeof result === 'object' ? result.value : 0;
}
