import { type DeviceProfile, pinLengths } from '@pos/core';
import { useCallback, useEffect, useReducer, useState } from 'react';
import { Button, ChoiceButton, Dialog, Keypad, type KeypadKey, Notice } from '../platform/index.ts';
import type { PinAttempts } from '../sync/index.ts';
import styles from './account.module.css';
import { api, messageOf } from './api.ts';
import { deviceStore } from './device-store.ts';
import { useNewPin } from './new-pin.tsx';
import { PhoneSignIn } from './phone-sign-in.tsx';
import { noAttempts, pauseSeconds } from './pin-attempts.ts';
import { Form, useTask } from './screen.tsx';
import { roleNames } from './texts.ts';
import { unlock } from './unlock.ts';

type StaffWithPin = DeviceProfile['staff'][number];
export type Seller = { id: string; name: string; role: 'owner' | 'cashier'; online: boolean };

type LockScreenProps = {
  profile: DeviceProfile;
  onOpen: (seller: Seller) => void;
  onRevoked: () => void;
  onProfileChange: () => void;
};

/** ใครกำลังขาย และใส่ PIN ใช้ได้ตอนไม่มีเน็ต */
export function LockScreen({ profile, onOpen, onRevoked, onProfileChange }: LockScreenProps) {
  const { staff, shop, register } = profile;
  const [selectedId, setSelectedId] = useState(staff[0]?.id);
  const [pin, setPin] = useState('');
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [forgot, setForgot] = useState(false);
  const person = staff.find((item) => item.id === selectedId) ?? staff[0];
  const pause = usePause(person?.id);

  // ใครล็อกหน้าจอก็ตาม สิทธิ์เจ้าของบนเซิร์ฟเวอร์ต้องไม่ค้างให้คนถัดไป
  useEffect(() => {
    api.endOwner();
  }, []);

  const check = async (who: StaffWithPin, entered: string) => {
    setChecking(true);
    setMessage(null);
    try {
      const result = await unlock(who, entered);
      if (result.status === 'open') {
        onOpen({ id: who.id, name: who.name, role: who.role, online: result.ownerOnline });
        return;
      }
      if (result.status === 'refused') {
        if (result.code === 'device_revoked' || result.code === 'device_required') onRevoked();
        setMessage(result.message);
      }
      if (result.status === 'wrong') setMessage('PIN ไม่ถูกต้อง ลองใหม่อีกครั้ง');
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
    if (next.length === pinLengths[person.role]) check(person, next);
  };

  // แท็บเล็ตที่ต่อแป้นพิมพ์กดตัวเลขได้เลย
  useEffect(() => {
    if (forgot) return;
    const onKeyDown = ({ key, ctrlKey, metaKey, altKey }: KeyboardEvent) => {
      if (ctrlKey || metaKey || altKey) return;
      if (/^[0-9]$/.test(key)) press(key as KeypadKey);
      if (key === 'Backspace') press('backspace');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  if (!person) return null;
  const length = pinLengths[person.role];
  return (
    <main className={styles.lock}>
      <header className={styles.lockShop}>
        <h1>{shop.name}</h1>
        <p>{register.name}</p>
      </header>
      <section className={styles.lockPad}>
        <h2>ใครกำลังขาย</h2>
        <div className={styles.people}>
          {staff.map((item) => (
            <ChoiceButton
              key={item.id}
              selected={item.id === person.id}
              onClick={() => {
                if (checking) return;
                setSelectedId(item.id);
                setPin('');
                setMessage(null);
              }}
            >
              <span className={styles.person}>
                <span>{item.name}</span>
                <span>{roleNames[item.role]}</span>
              </span>
            </ChoiceButton>
          ))}
        </div>
        <div className={styles.pinRow}>
          <span>{checking ? 'กำลังตรวจ' : `PIN ${length} หลัก`}</span>
          <span className={styles.dots} role="img" aria-label={`ใส่แล้ว ${pin.length} หลัก`}>
            {Array.from({ length }, (_, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: จุดเรียงตามตำแหน่ง
              <span key={index} data-filled={index < pin.length ? '' : undefined} />
            ))}
          </span>
        </div>
        {pause.seconds > 0 ? (
          <Notice tone="error" icon="lock">
            ใส่ PIN ผิดหลายครั้ง ลองใหม่ได้ใน {pause.seconds} วินาที
          </Notice>
        ) : (
          message && <Notice tone="error">{message}</Notice>
        )}
        <Keypad doubleZero={false} onKey={press} />
        <Button variant="plain" onClick={() => setForgot(true)}>
          ลืม PIN
        </Button>
      </section>
      {forgot && (
        <ForgotPin
          person={person}
          onClose={() => {
            setForgot(false);
            api.endOwner();
          }}
          onChanged={() => {
            deviceStore.changeAttempts(person.id, () => noAttempts).then(pause.refresh);
            setMessage(null);
            onProfileChange();
          }}
        />
      )}
    </main>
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
    // อ่านไม่ได้ก็ยังพักอยู่ เพราะ unlock ตรวจอีกครั้งก่อนรับ PIN
    refresh().catch(() => {});
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [refresh]);
  const seconds = pauseSeconds((staffId && attempts[staffId]) || noAttempts, Date.now());
  return { seconds, refresh };
}

type ForgotPinProps = { person: StaffWithPin; onClose: () => void; onChanged: () => void };

function ForgotPin({ person, onClose, onChanged }: ForgotPinProps) {
  const [step, setStep] = useState<'phone' | 'pin' | 'done'>('phone');
  const newPin = useNewPin('owner');
  const { busy, error, run } = useTask();

  if (person.role === 'cashier') {
    return (
      <Dialog title="ลืม PIN" onClose={onClose}>
        <p>ให้เจ้าของเข้าใช้ แล้วตั้ง PIN ใหม่ให้ {person.name} ที่เมนูพนักงาน</p>
      </Dialog>
    );
  }
  return (
    <Dialog title="ตั้ง PIN เจ้าของใหม่" onClose={onClose}>
      {step === 'phone' && (
        <>
          <p>ยืนยันด้วยเบอร์โทรที่ใช้สมัครร้าน</p>
          <PhoneSignIn onDone={() => setStep('pin')} />
        </>
      )}
      {step === 'pin' && (
        <Form
          submit="ตั้ง PIN ใหม่"
          busy={busy}
          error={error}
          onSubmit={() => {
            const pin = newPin.check();
            if (!pin) return;
            run(async () => {
              await api.updateStaff(person.id, { pin });
              onChanged();
              setStep('done');
            });
          }}
        >
          {newPin.fields}
        </Form>
      )}
      {step === 'done' && (
        <>
          <Notice icon="ok">ตั้ง PIN ใหม่แล้ว ใช้ PIN ใหม่เข้าใช้ได้เลย</Notice>
          <Button variant="next" onClick={onClose}>
            กลับไปใส่ PIN
          </Button>
        </>
      )}
    </Dialog>
  );
}
