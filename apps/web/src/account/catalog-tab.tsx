import type { DeviceProfile } from '@pos/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CatalogPage, type Connection } from '../catalog/index.ts';
import { Dialog, TextField } from '../platform/index.ts';
import { ApiError, api, messageOf } from './api.ts';
import { deviceStore } from './device-store.ts';
import { PhoneSignIn } from './phone-sign-in.tsx';
import { Form, onlyDigits, useTask } from './screen.tsx';
import { unlock } from './unlock.ts';

/** วิธียืนยันตัวใหม่เมื่อสิทธิ์เจ้าของหมดอายุ */
export type OwnerSignIn =
  | { method: 'pin'; person: DeviceProfile['staff'][number]; onSignedIn: () => void }
  | { method: 'otp'; shopId: string };

type CatalogTabProps = {
  signIn: OwnerSignIn;
  onEnded: () => void;
  onUnsavedChange: (unsaved: boolean) => void;
  leave: (action: () => void) => void;
};

/** หน้าสินค้า พร้อมขอ PIN หรือ SMS ใหม่ในหน้าเดิมเมื่อสิทธิ์หมดอายุ ค่าที่กรอกไว้จึงไม่หาย */
export function CatalogTab({ signIn, onEnded, onUnsavedChange, leave }: CatalogTabProps) {
  const [asking, setAsking] = useState(false);
  /** คำขอที่รอการยืนยันอยู่ ยืนยันครั้งเดียวทำต่อได้ทุกคำขอ */
  const waiting = useRef<((ok: boolean) => void)[]>([]);
  const latest = useRef(onEnded);
  useEffect(() => {
    latest.current = onEnded;
  });

  const connection = useMemo<Connection>(() => {
    const ask = () =>
      new Promise<boolean>((resolve) => {
        waiting.current.push(resolve);
        setAsking(true);
      });
    return {
      messageOf,
      request: async (...args) => {
        try {
          return await api.request(...args);
        } catch (error) {
          const code = error instanceof ApiError ? error.code : null;
          if (code === 'device_revoked') latest.current();
          if (code !== 'owner_required' || !(await ask())) throw error;
          return api.request(...args);
        }
      },
    };
  }, []);

  const finish = (ok: boolean) => {
    for (const resolve of waiting.current.splice(0)) resolve(ok);
    setAsking(false);
  };

  return (
    <>
      <CatalogPage
        connection={connection}
        openDatabase={deviceStore.database}
        onUnsavedChange={onUnsavedChange}
        leave={leave}
      />
      {asking && (
        <Dialog title="ยืนยันว่าเป็นเจ้าของ" onClose={() => finish(false)}>
          <p>ไม่ได้ใช้งานนานหรือเพิ่งต่อเน็ต ยืนยันแล้วทำต่อจากเดิมได้เลย</p>
          {signIn.method === 'pin' ? (
            <OwnerPin
              person={signIn.person}
              onDone={() => {
                signIn.onSignedIn();
                finish(true);
              }}
            />
          ) : (
            <PhoneSignIn
              onDone={async () => {
                // เบอร์ของร้านอื่นต้องไม่บันทึกสินค้าที่กรอกค้างไว้ลงร้านนั้น
                const { owner } = await api.me();
                if (owner?.shop?.id === signIn.shopId) finish(true);
                else onEnded();
              }}
            />
          )}
        </Dialog>
      )}
    </>
  );
}

type OwnerPinProps = { person: DeviceProfile['staff'][number]; onDone: () => void };

function OwnerPin({ person, onDone }: OwnerPinProps) {
  const [pin, setPin] = useState('');
  const { busy, error, run } = useTask();
  const submit = () =>
    run(async () => {
      const result = await unlock(person, pin);
      setPin('');
      if (result.status === 'open' && result.ownerOnline) return onDone();
      throw new ApiError(
        result.status,
        {
          open: 'ต่อเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจอินเทอร์เน็ตแล้วลองใหม่',
          wrong: 'PIN ไม่ถูกต้อง ลองใหม่อีกครั้ง',
          paused: 'ใส่ PIN ผิดหลายครั้ง รอสักครู่แล้วลองใหม่',
          refused: result.status === 'refused' ? result.message : '',
        }[result.status],
      );
    });
  return (
    <Form submit="ยืนยัน" busy={busy} disabled={pin.length < 6} error={error} onSubmit={submit}>
      <TextField
        label={`PIN 6 หลักของ ${person.name}`}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        autoFocus
        value={pin}
        onChange={(event) => setPin(onlyDigits(event.target.value, 6))}
      />
    </Form>
  );
}
