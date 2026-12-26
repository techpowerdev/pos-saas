import { type DeviceProfile, verifyPin } from '@pos/core';
import type { PinAttempts } from '../sync/index.ts';
import { ApiError, api, canWorkLocally } from './api.ts';
import { deviceStore } from './device-store.ts';
import { countAttempt, NO_ATTEMPTS, pauseSeconds, uncountAttempt } from './pin-attempts.ts';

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
  const before = await startAttempt(person.id, now);
  if (!before) return { status: 'paused' };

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
  await deviceStore.changeAttempts(person.id, () => NO_ATTEMPTS);
  return { status: 'open', ownerOnline: online === 'ok' };
}

/**
 * ตรวจ PIN เจ้าของเพื่ออนุมัติเรื่องเดียว ตรวจในเครื่องแม้มีเน็ต
 * เพราะคำสั่ง PIN ของเซิร์ฟเวอร์จะเปิดสิทธิ์เจ้าของให้เครื่องที่คนขายถืออยู่
 */
export async function checkOwnerPin(
  owner: StaffWithPin,
  pin: string,
): Promise<'correct' | 'wrong' | 'paused'> {
  if (!(await startAttempt(owner.id, Date.now()))) return 'paused';
  if (!(await verifyPin(pin, owner.pinHash))) return 'wrong';
  await deviceStore.changeAttempts(owner.id, () => NO_ATTEMPTS);
  return 'correct';
}

/** นับไว้ก่อนตรวจ คืนจำนวนครั้งก่อนนับ หรือ null ถ้ากำลังพัก */
async function startAttempt(staffId: string, now: number): Promise<PinAttempts | null> {
  const isPaused = (attempts: PinAttempts) => pauseSeconds(attempts, now) > 0;
  const before = await deviceStore.changeAttempts(staffId, (attempts) =>
    isPaused(attempts) ? attempts : countAttempt(attempts, now),
  );
  return isPaused(before) ? null : before;
}

async function askServer(staffId: string, pin: string) {
  try {
    await api.ownerPin(staffId, pin);
    return 'ok';
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (canWorkLocally(error)) return 'offline';
    if (error.code === 'pin_wrong') return 'wrong';
    return { status: 'refused', code: error.code, message: error.message } as const;
  }
}
