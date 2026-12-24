import { useState } from 'react';
import { Dialog } from '../platform/index.ts';
import { ApiError } from './api.ts';
import { PhoneSignIn } from './phone-sign-in.tsx';
import { useTask } from './screen.tsx';

/**
 * งานของเจ้าของที่เรียกเซิร์ฟเวอร์ ถ้าเข้าด้วย PIN แล้วงานต้องใช้ SMS จะขอยืนยันแล้วทำต่อให้
 * ถ้าสิทธิ์หมดอายุหรือเครื่องถูกถอด ให้หน้าหลักพากลับไปเริ่มใหม่
 */
export function useOwnerTask(onEnded: () => void) {
  const { busy, error, run: runTask } = useTask();
  const [waiting, setWaiting] = useState<(() => Promise<void>) | null>(null);

  const run = (task: () => Promise<void>) =>
    runTask(async () => {
      try {
        await task();
      } catch (caught) {
        const code = caught instanceof ApiError ? caught.code : null;
        if (code === 'otp_required') setWaiting(() => task);
        else if (code === 'owner_required' || code === 'device_revoked') onEnded();
        else throw caught;
      }
    });

  const confirm = waiting && (
    <Dialog title="ยืนยันว่าเป็นเจ้าของ" onClose={() => setWaiting(null)}>
      <p>เรื่องนี้ต้องยืนยันด้วยรหัส SMS ไปยังเบอร์ของเจ้าของร้าน</p>
      <PhoneSignIn
        onDone={() => {
          setWaiting(null);
          run(waiting);
        }}
      />
    </Dialog>
  );
  return { busy, error, run, confirm };
}
