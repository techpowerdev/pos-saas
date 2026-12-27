import { useEffect, useState, useSyncExternalStore } from 'react';
import { isSaleTimeUnsure, saleTime, watchSaleClock } from './sale-clock.ts';

const REFRESH_MS = 10_000;

/** ต้องยืนยันเวลาก่อนขายต่อ */
export const useSaleTimeUnsure = () => useSyncExternalStore(watchSaleClock, isSaleTimeUnsure);

/** เวลาขายจริงที่เดินเองบนจอ */
export function useSaleTime(): number {
  const [now, setNow] = useState(saleTime);
  useEffect(() => {
    const refresh = () => setNow(saleTime());
    const stop = watchSaleClock(refresh);
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      stop();
      clearInterval(timer);
    };
  }, []);
  return now;
}
