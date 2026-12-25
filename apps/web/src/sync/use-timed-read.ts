import { liveQuery } from 'dexie';
import { useEffect, useState } from 'react';
import type { DeviceDatabase } from './database.ts';

const REFRESH_MS = 60_000;

/**
 * ค่าที่เปลี่ยนตามเวลาด้วย แม้ข้อมูลในเครื่องไม่เปลี่ยน ปรับเองเมื่อข้อมูลเปลี่ยนรวมถึงจากแท็บอื่น
 * `null` คือยังอ่านไม่เสร็จหรืออ่านไม่ได้
 */
export function useTimedRead<T>(
  database: DeviceDatabase | null,
  read: (database: DeviceDatabase) => Promise<T>,
): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    setValue(null);
    if (!database) return;
    let isCurrent = true;
    // ต้องเป็น async ไม่งั้น Dexie ตามคำสั่ง await ข้างในไม่ได้ และปิด transaction ก่อนอ่านเสร็จ
    const watching = liveQuery(async () => read(database)).subscribe({
      next: (latest) => setValue(() => latest),
      error: () => {},
    });
    const timer = setInterval(async () => {
      try {
        const latest = await read(database);
        if (isCurrent) setValue(() => latest);
      } catch {
        // ใช้ค่าเดิมไปก่อน รอบหน้าอ่านใหม่
      }
    }, REFRESH_MS);
    return () => {
      isCurrent = false;
      watching.unsubscribe();
      clearInterval(timer);
    };
  }, [database, read]);
  return value;
}
