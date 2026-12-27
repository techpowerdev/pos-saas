import { useCallback, useRef, useState } from 'react';
import { type DeviceDatabase, LocalError, type LocalErrorCode } from '../sync/index.ts';
import { replaceCart, UncertainError } from './use-saved-cart.ts';

/** งานที่ไม่แตะบิลบนจอ การเก็บบิลซ้ำจึงทำต่อได้ */
const ASIDE = [
  'discard',
  'cancel-item',
  'cancel-ticket',
  'move',
  'forget-move',
  'service-charge',
] as const;
export type SwitchName = 'hold' | 'recall' | 'open' | 'leave' | 'send' | (typeof ASIDE)[number];

export type SwitchFailure = {
  name: SwitchName;
  code: LocalErrorCode;
  /** อ่านจากในเครื่องไม่ได้ จึงไม่รู้ว่าบันทึกไปแล้วหรือยัง ต้องลองใหม่เท่านั้น */
  isUnknown: boolean;
  retry: () => void;
};

type Switch<T> = {
  name: SwitchName;
  /** ทำก่อนทุกครั้ง ล้มแล้วถือว่ายังไม่ได้เริ่ม */
  prepare?: () => Promise<void>;
  /** สั่งซ้ำได้ผลเดิม */
  work: () => Promise<T>;
  /** อ่านจากในเครื่องว่าทำสำเร็จไปแล้ว */
  isDone: () => Promise<boolean>;
  /** เปลี่ยนจอหลังบันทึกสำเร็จเท่านั้น */
  onDone: (result: T) => void;
};

const codeOf = (error: unknown): LocalErrorCode =>
  error instanceof LocalError || error instanceof UncertainError ? error.code : 'storage_failed';

/** เบราว์เซอร์อาจบอกว่าล้มทั้งที่บันทึกแล้ว จึงดูในเครื่องก่อนบอกว่าไม่สำเร็จ */
async function workOrFind<T>(request: Switch<T>): Promise<T> {
  const { isDone } = request;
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

/** พัก เรียก ลบบิล และงานของโต๊ะ ทีละอย่าง แตะซ้ำระหว่างบันทึกไม่มีผล */
export function useBillSwitch(database: DeviceDatabase, onTabReplaced: () => void) {
  const running = useRef(false);
  const [isRunning, setIsRunning] = useState(false);
  const [failure, setFailure] = useState<SwitchFailure | null>(null);

  const run = async <T>(request: Switch<T>): Promise<void> => {
    if (running.current) return;
    running.current = true;
    setIsRunning(true);
    try {
      const { name, prepare } = request;
      await prepare?.();
      const work = () => workOrFind(request);
      const isAside = (ASIDE as readonly SwitchName[]).includes(name);
      const result = await (isAside ? work() : replaceCart(database, work));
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
