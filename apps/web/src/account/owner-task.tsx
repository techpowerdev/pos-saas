import { useState } from 'react';
import { Dialog } from '../platform/index.ts';
import { ApiError } from './api.ts';
import { PhoneSignIn } from './phone-sign-in.tsx';
import { useTask } from './screen.tsx';

const ENDED_CODES = ['owner_required', 'operator_required', 'device_revoked'];
const OWNER_PROMPT = {
  title: 'ยืนยันว่าเป็นเจ้าของ',
  text: 'เรื่องนี้ต้องยืนยันด้วยรหัส SMS ไปยังเบอร์ของเจ้าของร้าน',
};

/**
 * งานของเจ้าของที่เรียกเซิร์ฟเวอร์ ถ้าเข้าด้วย PIN แล้วงานต้องใช้ SMS จะขอยืนยันแล้วทำต่อให้
 * ถ้าสิทธิ์หมดอายุหรือเครื่องถูกถอด ให้หน้าหลักพากลับไปเริ่มใหม่
 */
export function useOwnerTask(onEnded: () => void, prompt = OWNER_PROMPT) {
  const { busy, error, run: runTask, clearError } = useTask();
  const [waiting, setWaiting] = useState<(() => Promise<void>) | null>(null);

  const run = (task: () => Promise<void>) =>
    runTask(async () => {
      try {
        await task();
      } catch (caught) {
        const code = caught instanceof ApiError ? caught.code : null;
        if (code === 'otp_required') setWaiting(() => task);
        else if (code && ENDED_CODES.includes(code)) onEnded();
        else throw caught;
      }
    });

  const confirm = waiting && (
    <Dialog title={prompt.title} onClose={() => setWaiting(null)}>
      <p>{prompt.text}</p>
      <PhoneSignIn
        onDone={() => {
          setWaiting(null);
          run(waiting);
        }}
      />
    </Dialog>
  );
  return { busy, error, run, clearError, confirm };
}
