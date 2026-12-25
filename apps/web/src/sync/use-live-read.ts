import { liveQuery } from 'dexie';
import { useCallback, useEffect, useState } from 'react';

/** `loading` คือยังไม่เคยอ่านเสร็จ */
export type LiveRead<T> = 'loading' | 'failed' | { value: T };

/** อ่านใหม่เองเมื่อข้อมูลในเครื่องเปลี่ยน รวมถึงจากแท็บอื่น `read` ต้องคงเดิมจนกว่าสิ่งที่อ่านจะเปลี่ยน */
export function useLiveRead<T>(read: () => Promise<T>) {
  const [result, setResult] = useState<LiveRead<T>>('loading');
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` คือการกดลองใหม่
  useEffect(() => {
    // ต้องเป็น async ไม่งั้น Dexie ตามคำสั่ง await ข้างในไม่ได้ และปิด transaction ก่อนอ่านเสร็จ
    const watching = liveQuery(async () => read()).subscribe({
      next: (value) => setResult({ value }),
      error: () => setResult('failed'),
    });
    return () => watching.unsubscribe();
  }, [read, attempt]);
  const retry = useCallback(() => {
    setResult('loading');
    setAttempt((count) => count + 1);
  }, []);
  return { result, retry };
}
