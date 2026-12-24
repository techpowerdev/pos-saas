import { liveQuery } from 'dexie';
import { useEffect, useState } from 'react';
import { readSyncStatus, type SyncStatus } from './contact.ts';
import type { DeviceDatabase } from './database.ts';

/** จำนวนวันที่ไม่ต่อเน็ตเปลี่ยนตามเวลา แม้ข้อมูลในเครื่องไม่เปลี่ยน */
const REFRESH_MS = 60_000;

/** สถานะการส่งที่ปรับเองเมื่อข้อมูลเปลี่ยน รวมถึงจากแท็บอื่น `null` คือยังอ่านไม่เสร็จหรืออ่านไม่ได้ */
export function useSyncStatus(database: DeviceDatabase | null): SyncStatus | null {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  useEffect(() => {
    setStatus(null);
    if (!database) return;
    let isCurrent = true;
    // ต้องเป็น async ไม่งั้น Dexie ตามคำสั่ง await ข้างในไม่ได้ และปิด transaction ก่อนอ่านเสร็จ
    const watching = liveQuery(async () => readSyncStatus(database)).subscribe({
      next: setStatus,
      error: () => {},
    });
    const timer = setInterval(async () => {
      const latest = await readSyncStatus(database).catch(() => null);
      if (isCurrent && latest) setStatus(latest);
    }, REFRESH_MS);
    return () => {
      isCurrent = false;
      watching.unsubscribe();
      clearInterval(timer);
    };
  }, [database]);
  return status;
}
