import type { ReactNode } from 'react';
import { Button, Notice } from '../platform/index.ts';
import {
  sendPreviousNow,
  syncNow,
  useHeldBills,
  useOpenShift,
  useSyncStatus,
  useTicketCount,
} from '../sync/index.ts';
import { ApiError } from './api.ts';
import { useTask } from './screen.tsx';
import { useDeviceDatabase } from './use-device-database.ts';

/** งานที่เครื่องนี้ยังไม่ได้ส่ง ไม่แสดงอะไรเมื่อส่งครบแล้ว */
export function UnsentNotice({ children }: { children: ReactNode }) {
  const status = useSyncStatus(useDeviceDatabase().database);
  const { busy, error, run } = useTask();
  const previous = status?.previous.waiting ?? 0;
  const waiting = (status?.pending ?? 0) + previous;
  const send = () =>
    run(async () => {
      const sent = await Promise.all([syncNow(), previous === 0 || sendPreviousNow()]);
      if (!sent.every(Boolean)) {
        throw new ApiError('offline', 'ยังส่งไม่สำเร็จ ตรวจอินเทอร์เน็ตแล้วลองใหม่ ถ้ายังไม่ได้ให้ติดต่อผู้ดูแลระบบ');
      }
    });
  if (waiting === 0) return null;
  return (
    <>
      <Notice tone="error" icon="cloud">
        มี {waiting.toLocaleString('en')} รายการที่ยังไม่ได้ส่ง อยู่ในเครื่องนี้ที่เดียว {children}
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

/** โต๊ะที่ยังไม่คิดเงินไม่เคยส่งขึ้นเซิร์ฟเวอร์เหมือนบิลที่พัก */
function TablesNotice() {
  const count = useTicketCount(useDeviceDatabase().database);
  if (count === 0) return null;
  return (
    <Notice tone="error">
      มีโต๊ะที่ยังไม่คิดเงิน {count} โต๊ะ ถ้าจับคู่ใหม่ตอนนี้รายการของโต๊ะจะไม่ตามมา ถ้ายังขายได้ควรคิดเงินหรือยกเลิกให้หมดก่อน
    </Notice>
  );
}

/** กะเป็นของเครื่อง จับคู่ใหม่แล้วได้เครื่องใหม่ จึงกลับมาปิดกะเดิมไม่ได้ */
function OpenShiftNotice() {
  const shift = useOpenShift(useDeviceDatabase().database);
  if (!shift) return null;
  return (
    <Notice tone="error">
      กะในเครื่องนี้ยังไม่ปิด ถ้าจับคู่ใหม่ตอนนี้จะปิดกะเดิมไม่ได้อีก ถ้ายังใช้เครื่องนี้ได้ควรนับเงินและปิดกะก่อน
    </Notice>
  );
}

/** วางไว้ทุกที่ที่จับคู่เครื่องนี้ใหม่ได้ */
export const UnsentBeforePairing = () => (
  <>
    <HeldNotice />
    <TablesNotice />
    <OpenShiftNotice />
    <UnsentNotice>
      ถ้าจับคู่กับร้านเดิม แอปจะส่งต่อให้เจ้าของตรวจเอง ถ้าจับคู่กับร้านอื่นจะส่งไม่ได้อีก ควรส่งให้ครบก่อน
    </UnsentNotice>
  </>
);
