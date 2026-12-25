import { useCallback, useRef, useState } from 'react';
import {
  type DeviceDatabase,
  type HeldBill,
  LocalError,
  type LocalErrorCode,
  readHeldBills,
} from '../sync/index.ts';
import { replaceCart, UncertainError } from './use-saved-cart.ts';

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
  error instanceof LocalError || error instanceof UncertainError ? error.code : 'storage_failed';

/** เบราว์เซอร์อาจบอกว่าล้มทั้งที่บันทึกแล้ว จึงดูในเครื่องก่อนบอกว่าไม่สำเร็จ */
async function workOrFind<T>(database: DeviceDatabase, request: Switch<T>): Promise<T> {
  const isDone = async () => request.isDone(await readHeldBills(database));
  try {
    return await request.work();
  } catch (error) {
    if (codeOf(error) === 'tab_replaced') throw error;
    const uncertain = new UncertainError(codeOf(error), isDone);
    const isSaved = await isDone().catch(() => {
      throw uncertain;
    });
    if (!isSaved) throw error;
    return request.work().catch((again) => {
      throw codeOf(again) === 'tab_replaced' ? again : uncertain;
    });
  }
}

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
      const work = () => workOrFind(database, request);
      // การลบไม่แตะบิลบนจอ
      const result = await (request.name === 'discard' ? work() : replaceCart(database, work));
      setFailure(null);
      request.onDone(result);
    } catch (error) {
      if (codeOf(error) === 'tab_replaced') return onTabReplaced();
      const retry = () => void run(request);
      const isUnknown = error instanceof UncertainError;
      setFailure({ name: request.name, code: codeOf(error), isUnknown, retry });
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
