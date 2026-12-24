import { type DeviceProfile, deviceProfileSchema } from '@pos/core';
import { noAttempts, type PinAttempts, readPinAttempts } from './pin-attempts.ts';

/**
 * สิ่งที่เครื่องต้องจำเพื่อเข้าใช้ตอนไม่มีเน็ต
 * เก็บใน localStorage ชั่วคราว ย้ายไปฐานข้อมูลในเครื่องเมื่องาน A3 รวมแล้ว โดยแก้ที่ไฟล์นี้ไฟล์เดียว
 */
const keys = {
  profile: 'pos.device',
  attempts: 'pos.pin-attempts',
  ownerMustEnd: 'pos.owner-must-end',
  revoked: 'pos.device-revoked',
};

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}
const write = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));

const allAttempts = () => (read(keys.attempts) ?? {}) as Record<string, unknown>;

export const deviceStore = {
  profile(): DeviceProfile | null {
    const result = deviceProfileSchema.safeParse(read(keys.profile));
    return result.success ? result.data : null;
  },
  saveProfile: (profile: DeviceProfile) => write(keys.profile, profile),

  attempts: (staffId: string): PinAttempts => readPinAttempts(allAttempts()[staffId]),
  saveAttempts: (staffId: string, attempts: PinAttempts) =>
    write(keys.attempts, { ...allAttempts(), [staffId]: attempts }),
  clearAttempts: (staffId: string) => deviceStore.saveAttempts(staffId, noAttempts),

  /** เครื่องที่รู้แล้วว่าถูกถอด ตัดเน็ตแล้วก็ยังใช้ไม่ได้ */
  revoked: () => read(keys.revoked) === true,
  setRevoked: (value: boolean) => write(keys.revoked, value),

  /** จับคู่ใหม่หรือไม่ได้จับคู่แล้ว ลบเฉพาะข้อมูลเข้าใช้ ไม่แตะบิลที่ค้าง */
  forget() {
    for (const key of [keys.profile, keys.attempts, keys.revoked]) localStorage.removeItem(key);
  },

  ownerMustEnd: () => read(keys.ownerMustEnd) === true,
  setOwnerMustEnd: (value: boolean) => write(keys.ownerMustEnd, value),
};
