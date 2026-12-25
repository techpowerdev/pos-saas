import type { ReactNode } from 'react';
import { Button, Notice } from '../platform/index.ts';
import { syncNow, useHeldBills, useSyncStatus } from '../sync/index.ts';
import { ApiError } from './api.ts';
import { useTask } from './screen.tsx';
import { useDeviceDatabase } from './use-device-database.ts';

/** งานที่เครื่องนี้ยังไม่ได้ส่ง ไม่แสดงอะไรเมื่อส่งครบแล้ว */
export function UnsentNotice({ children }: { children: ReactNode }) {
  const status = useSyncStatus(useDeviceDatabase().database);
  const { busy, error, run } = useTask();
  const send = () =>
    run(async () => {
      if (!(await syncNow())) {
        throw new ApiError('offline', 'ยังส่งไม่สำเร็จ ตรวจอินเทอร์เน็ตแล้วลองใหม่ ถ้ายังไม่ได้ให้ติดต่อผู้ดูแลระบบ');
      }
    });
  if (!status?.pending) return null;
  return (
    <>
      <Notice tone="error" icon="cloud">
        มี {status.pending.toLocaleString('en')} รายการที่ยังไม่ได้ส่ง อยู่ในเครื่องนี้ที่เดียว {children}
      </Notice>
      {error && <Notice tone="error">{error}</Notice>}
      <Button disabled={busy} onClick={send}>
        {busy ? 'กำลังส่ง' : 'ลองส่งอีกครั้ง'}
      </Button>
    </>
  );
}

/** บิลที่พักไม่เคยส่งขึ้นเซิร์ฟเวอร์ จับคู่ใหม่แล้วจึงเปิดไม่ได้อีก */
function HeldNotice() {
  const count = useHeldBills(useDeviceDatabase().database)?.length ?? 0;
  if (count === 0) return null;
  return (
    <Notice tone="error">
      มีบิลที่พักไว้ {count} บิล ถ้าจับคู่ใหม่ตอนนี้จะเปิดบิลเหล่านี้ไม่ได้อีก ถ้ายังขายได้ควรขายต่อหรือลบให้หมดก่อน
    </Notice>
  );
}

/** วางไว้ทุกที่ที่จับคู่เครื่องนี้ใหม่ได้ */
export const UnsentBeforePairing = () => (
  <>
    <HeldNotice />
    <UnsentNotice>
      ถ้าจับคู่ใหม่ตอนนี้ รายการเหล่านี้จะยังอยู่ในเครื่อง แต่แอปส่งให้เองไม่ได้อีก ควรส่งให้ครบก่อน
    </UnsentNotice>
  </>
);
