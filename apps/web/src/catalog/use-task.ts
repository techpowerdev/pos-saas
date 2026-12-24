import { useState } from 'react';
import type { Connection } from './connection.ts';

/** ทำทีละอย่าง กดซ้ำระหว่างรอไม่มีผล และเก็บข้อความเมื่อไม่สำเร็จ */
export function useTask(messageOf: Connection['messageOf']) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}
