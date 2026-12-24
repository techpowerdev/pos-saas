import { useCallback, useEffect, useState } from 'react';
import type { DeviceDatabase } from '../sync/index.ts';
import { deviceStore } from './device-store.ts';

/** ฐานข้อมูลที่แอปเปิดไว้แล้ว `failed` คือเปิดไม่ได้หรือยังไม่ได้จับคู่ */
export function useDeviceDatabase() {
  const [database, setDatabase] = useState<DeviceDatabase | null>(null);
  const [failed, setFailed] = useState(false);
  const retry = useCallback(async () => {
    setFailed(false);
    const opened = await deviceStore.database().catch(() => null);
    setDatabase(opened);
    setFailed(!opened);
  }, []);
  useEffect(() => {
    void retry();
  }, [retry]);
  return { database, failed, retry };
}
