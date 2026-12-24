import type { DeviceProfile } from '@pos/core';
import type { DeviceAccess, DeviceDatabase, EnrolledDevice, PinAttempts } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';

const INITIAL_ACCESS: DeviceAccess = { profile: null, revoked: false, pinAttempts: {} };
const NO_ATTEMPTS: PinAttempts = { wrong: 0, pausedUntil: 0 };

/** ข้อมูลที่เครื่องใช้ให้คนเข้าใช้ตอนไม่มีเน็ต */
export function readDeviceAccess(database: DeviceDatabase): Promise<DeviceAccess> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, async () => {
      await database.requireDevice();
      return { ...INITIAL_ACCESS, ...(await database.readState('access')) };
    }),
  );
}

/** แก้ในครั้งเดียว สองแท็บที่แก้พร้อมกันจึงไม่ทับกัน คืนค่าก่อนแก้ */
function change(
  database: DeviceDatabase,
  next: (access: DeviceAccess, device: EnrolledDevice) => Partial<DeviceAccess>,
): Promise<DeviceAccess> {
  return withLocalErrors(() =>
    database.transaction('rw', database.state, async () => {
      const device = await database.requireActiveDevice();
      const before = { ...INITIAL_ACCESS, ...(await database.readState('access')) };
      await database.writeState('access', { ...before, ...next(before, device) });
      return before;
    }),
  );
}

/** เซิร์ฟเวอร์ยืนยันแล้วว่าเครื่องนี้ยังใช้ได้ ไม่รับข้อมูลของเครื่องอื่น */
export async function saveDeviceProfile(
  database: DeviceDatabase,
  profile: DeviceProfile,
): Promise<void> {
  await change(database, (_access, device) => {
    if (profile.shop.id !== device.shopId) throw new LocalError('wrong_shop');
    if (profile.device.id !== device.deviceId) throw new LocalError('wrong_device');
    return { profile, revoked: false };
  });
}

/** เครื่องที่รู้แล้วว่าถูกถอด ตัดเน็ตแล้วก็ยังใช้ไม่ได้ */
export async function markDeviceRevoked(database: DeviceDatabase): Promise<void> {
  await change(database, () => ({ revoked: true }));
}

/** ลบเฉพาะข้อมูลเข้าใช้ งานที่ยังไม่ส่งอยู่ครบ */
export async function forgetDeviceAccess(database: DeviceDatabase): Promise<void> {
  await change(database, () => INITIAL_ACCESS);
}

/** แก้จำนวนครั้งที่ใส่ PIN ผิดของคนหนึ่ง คืนค่าก่อนแก้ */
export async function changePinAttempts(
  database: DeviceDatabase,
  staffId: string,
  next: (attempts: PinAttempts) => PinAttempts,
): Promise<PinAttempts> {
  const before = await change(database, ({ pinAttempts }) => ({
    pinAttempts: { ...pinAttempts, [staffId]: next(pinAttempts[staffId] ?? NO_ATTEMPTS) },
  }));
  return before.pinAttempts[staffId] ?? NO_ATTEMPTS;
}
