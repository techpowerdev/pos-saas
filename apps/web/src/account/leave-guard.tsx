import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog } from '../platform/index.ts';

/** ถามก่อนออกจากหน้าที่มีค่ายังไม่บันทึก ทั้งปุ่มในแอปและการปิดหรือโหลดหน้าใหม่ */
export function useLeaveGuard() {
  const [unsaved, onUnsavedChange] = useState(false);
  const [waiting, setWaiting] = useState<(() => void) | null>(null);

  useEffect(() => {
    if (!unsaved) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [unsaved]);

  const leave = useCallback(
    (action: () => void) => {
      if (unsaved) setWaiting(() => action);
      else action();
    },
    [unsaved],
  );

  const leaveDialog = waiting && (
    <Dialog title="ยังไม่ได้บันทึก" onClose={() => setWaiting(null)}>
      <p>ถ้าออกจากหน้านี้ ค่าที่แก้ไว้จะหายไป</p>
      <Button variant="next" onClick={() => setWaiting(null)}>
        อยู่หน้านี้ต่อ
      </Button>
      <Button
        variant="danger"
        onClick={() => {
          setWaiting(null);
          waiting();
        }}
      >
        ทิ้งที่แก้แล้วออก
      </Button>
    </Dialog>
  );
  return { leave, onUnsavedChange, leaveDialog };
}
