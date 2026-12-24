import { type DeviceProfile, verifyPin } from '@pos/core';
import type { PinAttempts } from '../sync/index.ts';
import { ApiError, api } from './api.ts';
import { deviceStore } from './device-store.ts';
import { countAttempt, noAttempts, pauseSeconds, uncountAttempt } from './pin-attempts.ts';

type StaffWithPin = DeviceProfile['staff'][number];

export type UnlockResult =
  /** ownerOnline คือได้สิทธิ์เจ้าของจากเซิร์ฟเวอร์ด้วย ถ้าไม่มีเน็ตจะเข้าใช้ได้เฉพาะงานในเครื่อง */
  | { status: 'open'; ownerOnline: boolean }
  | { status: 'wrong' }
  | { status: 'paused' }
  | { status: 'refused'; code: string; message: string };

/** คนขายตรวจในเครื่องเสมอ ส่วนเจ้าของถามเซิร์ฟเวอร์ก่อน และตรวจในเครื่องเมื่อไม่มีเน็ต */
export async function unlock(person: StaffWithPin, pin: string): Promise<UnlockResult> {
  const now = Date.now();
  const isPaused = (attempts: PinAttempts) => pauseSeconds(attempts, now) > 0;
  const before = await deviceStore.changeAttempts(person.id, (attempts) =>
    isPaused(attempts) ? attempts : countAttempt(attempts, now),
  );
  if (isPaused(before)) return { status: 'paused' };

  const online = person.role === 'owner' ? await askServer(person.id, pin) : 'offline';
  if (typeof online === 'object') {
    // เซิร์ฟเวอร์ไม่ได้ตรวจ PIN ครั้งนี้ จึงไม่นับ
    await deviceStore.changeAttempts(person.id, (attempts) =>
      uncountAttempt(attempts, before, now),
    );
    return online;
  }
  const correct = online === 'offline' ? await verifyPin(pin, person.pinHash) : online === 'ok';
  if (!correct) return { status: 'wrong' };
  await deviceStore.changeAttempts(person.id, () => noAttempts);
  return { status: 'open', ownerOnline: online === 'ok' };
}

async function askServer(staffId: string, pin: string) {
  try {
    await api.ownerPin(staffId, pin);
    return 'ok';
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.code === 'offline') return 'offline';
    if (error.code === 'pin_wrong') return 'wrong';
    return { status: 'refused', code: error.code, message: error.message } as const;
  }
}
