import { useCallback, useRef, useState } from 'react';
import {
  type DeviceDatabase,
  type HeldBill,
  LocalError,
  type LocalErrorCode,
  readHeldBills,
} from '../sync/index.ts';

export type SwitchName = 'hold' | 'recall' | 'discard';

export type SwitchFailure = {
  name: SwitchName;
  code: LocalErrorCode;
  /** อ่านจากในเครื่องไม่ได้ จึงไม่รู้ว่าบันทึกไปแล้วหรือยัง ต้องลองใหม่เท่านั้น */
  isUnknown: boolean;
  retry: () => void;
};

type Switch<T> = {
  name: SwitchName;
  /** สั่งซ้ำได้ผลเดิม */
  work: () => Promise<T>;
  /** ดูจากบิลที่พักในเครื่องว่าทำสำเร็จไปแล้ว */
  isDone: (held: readonly HeldBill[]) => boolean;
  /** เปลี่ยนจอหลังบันทึกสำเร็จเท่านั้น */
  onDone: (result: T) => void;
};

const codeOf = (error: unknown): LocalErrorCode =>
  error instanceof LocalError ? error.code : 'storage_failed';

/** พัก เรียก และลบบิลทีละอย่าง แตะซ้ำระหว่างบันทึกไม่มีผล */
export function useBillSwitch(database: DeviceDatabase, onTabReplaced: () => void) {
  const running = useRef(false);
  const [isRunning, setIsRunning] = useState(false);
  const [failure, setFailure] = useState<SwitchFailure | null>(null);

  const run = async <T>(request: Switch<T>): Promise<void> => {
    if (running.current) return;
    running.current = true;
    setIsRunning(true);
    try {
      let result: T;
      try {
        result = await request.work();
      } catch (error) {
        if (codeOf(error) === 'tab_replaced') throw error;
        const held = await readHeldBills(database).catch(() => null);
        if (!held || !request.isDone(held)) {
          const retry = () => void run(request);
          const { name } = request;
          return setFailure({ name, code: codeOf(error), isUnknown: !held, retry });
        }
        result = await request.work();
      }
      setFailure(null);
      request.onDone(result);
    } catch (error) {
      if (codeOf(error) === 'tab_replaced') return onTabReplaced();
      const retry = () => void run(request);
      setFailure({ name: request.name, code: codeOf(error), isUnknown: true, retry });
    } finally {
      running.current = false;
      setIsRunning(false);
    }
  };

  return {
    run,
    isRunning,
    /** ค่าปัจจุบัน ใช้ในตัวรับการแตะที่อาจมาก่อนจอวาดใหม่ */
    isRunningNow: useCallback(() => running.current, []),
    failure,
    closeFailure: () => setFailure(null),
  };
}
