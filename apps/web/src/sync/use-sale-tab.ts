import { useEffect, useRef, useState } from 'react';
import type { DeviceDatabase } from './database.ts';
import { holdSaleTab, type SaleTabHold, type SaleTabState } from './sale-tab.ts';

/** ขอสิทธิ์ขายตลอดเวลาที่หน้านี้เปิดอยู่ */
export function useSaleTab(database: DeviceDatabase | null) {
  const [state, setState] = useState<SaleTabState>({ name: 'opening' });
  const hold = useRef<SaleTabHold | null>(null);
  useEffect(() => {
    if (!database) return;
    setState({ name: 'opening' });
    const current = holdSaleTab(database, setState);
    hold.current = current;
    return () => {
      hold.current = null;
      current.release();
    };
  }, [database]);
  return {
    state,
    takeOver: () => hold.current?.takeOver(),
    restart: () => hold.current?.restart(),
  };
}
