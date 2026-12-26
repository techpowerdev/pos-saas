import type { LegalStatus } from '@pos/core';
import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { useTask } from './screen.tsx';

/** ข้อตกลงที่ใช้อยู่ โหลดเมื่อเปิดหน้า `null` คือยังไม่ได้คำตอบ */
export function useLegal() {
  const [legal, setLegal] = useState<LegalStatus | null>(null);
  const { busy, error, run } = useTask();
  const load = () =>
    run(async () => {
      setLegal(null);
      setLegal(await api.legal());
    });
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    load();
  }, []);
  return { legal, busy, error, load };
}
