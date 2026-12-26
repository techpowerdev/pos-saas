import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { DeviceDatabase } from './database.ts';
import { ticketFreshness, watchTickets } from './ticket-sync.ts';
import { countTickets, type PayProblem, readPayProblem } from './tickets.ts';
import { useLiveRead } from './use-live-read.ts';

/** จำนวนโต๊ะที่ยังไม่คิดเงิน ได้ 0 เมื่อยังอ่านไม่เสร็จหรืออ่านไม่ได้ */
export function useTicketCount(database: DeviceDatabase | null): number {
  const read = useCallback(async () => (database ? countTickets(database) : 0), [database]);
  const { result } = useLiveRead(read);
  return typeof result === 'object' ? result.value : 0;
}

/** จอนี้แสดงโต๊ะอยู่ จึงต้องรับงานของเครื่องอื่นถี่ขึ้น */
export function useWatchedTickets(isWatching: boolean): void {
  useEffect(() => (isWatching ? watchTickets() : undefined), [isWatching]);
}

/** โต๊ะที่เห็นอยู่เป็นข้อมูลของเวลาไหน */
export const useTicketFreshness = () =>
  useSyncExternalStore(ticketFreshness.subscribe, ticketFreshness.read);

/** สิ่งที่ต้องบอกก่อนรับเงินของโต๊ะที่กำลังคิดเงิน `null` คือคิดเงินต่อได้ */
export function usePayProblem(database: DeviceDatabase): PayProblem | null {
  const read = useCallback(() => readPayProblem(database), [database]);
  const { result } = useLiveRead(read);
  return typeof result === 'object' ? result.value : null;
}
