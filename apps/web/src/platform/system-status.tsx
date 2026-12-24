import { useEffect, useState } from 'react';

const messages = {
  checking: 'กำลังตรวจระบบ',
  ready: 'ระบบพร้อมใช้งาน',
  unavailable: 'ต่อเซิร์ฟเวอร์ไม่ได้',
};

/** หน้าชั่วคราวของงานวางโครง ใช้ยืนยันว่าหน้าเว็บ API และฐานข้อมูลต่อกันครบ */
export function SystemStatus() {
  const [status, setStatus] = useState<keyof typeof messages>('checking');

  useEffect(() => {
    const controller = new AbortController();
    fetch('/readyz', { signal: controller.signal })
      .then((response) => setStatus(response.ok ? 'ready' : 'unavailable'))
      .catch(() => {
        if (!controller.signal.aborted) setStatus('unavailable');
      });
    return () => controller.abort();
  }, []);

  return (
    <main>
      <h1>POS</h1>
      <p role="status">{messages[status]}</p>
    </main>
  );
}
