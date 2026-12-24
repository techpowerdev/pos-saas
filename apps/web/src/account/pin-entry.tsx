import { PIN_LENGTHS, type Staff } from '@pos/core';
import { useCallback, useEffect, useLayoutEffect, useReducer, useState } from 'react';
import { Keypad, type KeypadKey, Notice } from '../platform/index.ts';
import type { PinAttempts } from '../sync/index.ts';
import styles from './account.module.css';
import { messageOf } from './api.ts';
import { deviceStore } from './device-store.ts';
import { NO_ATTEMPTS, pauseSeconds } from './pin-attempts.ts';

type PinEntryOptions = {
  person: Pick<Staff, 'id' | 'role'> | undefined;
  /** ปิดเมื่อมีช่องกรอกอื่นซ้อนอยู่ ตัวเลขที่พิมพ์จึงไม่เข้าที่นี่ */
  keyboard?: boolean;
  /** ตรวจ PIN ที่ครบหลักแล้ว คืนข้อความเมื่อไม่ผ่าน */
  onPin: (pin: string) => Promise<string | null>;
};

/** การใส่ PIN ของหน้าล็อกและหน้าขออนุมัติ กดซ้ำระหว่างตรวจหรือระหว่างพักไม่มีผล */
export function usePinEntry({ person, keyboard = true, onPin }: PinEntryOptions) {
  const [pin, setPin] = useState('');
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const pause = usePause(person?.id);
  const length = PIN_LENGTHS[person?.role ?? 'cashier'];

  const check = async (entered: string) => {
    setChecking(true);
    setMessage(null);
    try {
      setMessage(await onPin(entered));
    } catch (error) {
      setMessage(messageOf(error));
    } finally {
      await pause.refresh().catch(() => {});
      setPin('');
      setChecking(false);
    }
  };

  const press = (key: KeypadKey) => {
    if (!person || checking || pause.seconds > 0) return;
    if (key === 'backspace') {
      setPin(pin.slice(0, -1));
      return;
    }
    const next = pin + key;
    setPin(next);
    if (next.length === length) check(next);
  };

  // แท็บเล็ตที่ต่อแป้นพิมพ์กดตัวเลขได้เลย ต้องพร้อมก่อนแผงตัวเลขขึ้นจอ ไม่งั้นตัวแรกที่พิมพ์ทันทีจะหาย
  useLayoutEffect(() => {
    if (!keyboard) return;
    const onKeyDown = ({ key, ctrlKey, metaKey, altKey }: KeyboardEvent) => {
      if (ctrlKey || metaKey || altKey) return;
      if (/^[0-9]$/.test(key)) press(key as KeypadKey);
      if (key === 'Backspace') press('backspace');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const clear = () => {
    setPin('');
    setMessage(null);
  };
  return {
    checking,
    clear,
    refreshPause: pause.refresh,
    view: { pin, length, checking, message, pausedSeconds: pause.seconds, onKey: press },
  };
}

type PinEntryProps = ReturnType<typeof usePinEntry>['view'];

export function PinEntry({ pin, length, checking, message, pausedSeconds, onKey }: PinEntryProps) {
  return (
    <>
      <div className={styles.pinRow}>
        <span>{checking ? 'กำลังตรวจ' : `PIN ${length} หลัก`}</span>
        <span className={styles.dots} role="img" aria-label={`ใส่แล้ว ${pin.length} หลัก`}>
          {Array.from({ length }, (_, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: จุดเรียงตามตำแหน่ง
            <span key={index} data-filled={index < pin.length ? '' : undefined} />
          ))}
        </span>
      </div>
      {pausedSeconds > 0 ? (
        <Notice tone="error" icon="lock">
          ใส่ PIN ผิดหลายครั้ง ลองใหม่ได้ใน {pausedSeconds} วินาที
        </Notice>
      ) : (
        message && <Notice tone="error">{message}</Notice>
      )}
      <Keypad doubleZero={false} onKey={onKey} />
    </>
  );
}

/** เวลาพักที่เหลือ อ่านจากที่เก็บถาวร ปิดแอปแล้วเปิดใหม่จึงยังพักอยู่ */
function usePause(staffId: string | undefined) {
  const [, tick] = useReducer((count: number) => count + 1, 0);
  const [attempts, setAttempts] = useState<Record<string, PinAttempts>>({});
  const refresh = useCallback(async () => {
    if (!staffId) return;
    const latest = await deviceStore.attempts(staffId);
    setAttempts((all) => ({ ...all, [staffId]: latest }));
  }, [staffId]);
  useEffect(() => {
    // อ่านไม่ได้ก็ยังพักอยู่ เพราะตัวตรวจ PIN ดูอีกครั้งก่อนรับ
    refresh().catch(() => {});
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [refresh]);
  const seconds = pauseSeconds((staffId && attempts[staffId]) || NO_ATTEMPTS, Date.now());
  return { seconds, refresh };
}
