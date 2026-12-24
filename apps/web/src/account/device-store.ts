import { type DeviceProfile, deviceProfileSchema, type Enrolled } from '@pos/core';
import {
  changePinAttempts,
  type DeviceDatabase,
  enrollDevice,
  forgetDeviceAccess,
  isBrowserSafe,
  LocalError,
  markDeviceRevoked,
  openCurrentDevice,
  type PinAttempts,
  readDeviceAccess,
  saveDeviceProfile,
  storageStatus,
} from '../sync/index.ts';
import { NO_ATTEMPTS } from './pin-attempts.ts';

/**
 * สิ่งที่เครื่องจำไว้ให้เข้าใช้ตอนไม่มีเน็ต อยู่ในฐานข้อมูลของเครื่องที่จับคู่ (กลุ่ม sync)
 * ยกเว้น `ownerMustEnd` ซึ่งอยู่ใน localStorage เพราะเป็นเรื่องของเบราว์เซอร์
 * มือถือเจ้าของที่ไม่ได้จับคู่ก็ต้องใช้
 */
const OWNER_MUST_END_KEY = 'pos.owner-must-end';

/** พอสำหรับสร้างฐานข้อมูลและเก็บข้อมูลร้านชุดแรก */
const MINIMUM_FREE_BYTES = 20 * 1024 * 1024;

const reload = () => location.reload();
/** อีกแท็บเปลี่ยนเครื่องหรือข้อมูลถูกล้างไปแล้ว หน้านี้จึงใช้ต่อไม่ได้ */
const OUTDATED_CODES = ['device_replaced', 'wrong_device', 'not_enrolled'];

let opening: Promise<DeviceDatabase | null> | null = null;

function open(): Promise<DeviceDatabase | null> {
  if (!opening) {
    const started = openCurrentDevice({ onOutdated: reload });
    opening = started;
    // ไม่จำว่ายังไม่ได้จับคู่หรือเปิดไม่ได้ เพราะอีกแท็บอาจจับคู่ให้ทีหลัง
    const forget = () => {
      if (opening === started) opening = null;
    };
    started.then((database) => database ?? forget(), forget);
  }
  return opening;
}

/** ทำงานกับฐานของเครื่องปัจจุบัน ถ้ายังไม่ได้จับคู่จะไม่ทำอะไรและคืน `otherwise` */
async function withDevice<T>(
  otherwise: T,
  work: (database: DeviceDatabase) => Promise<T>,
): Promise<T> {
  const database = await open();
  if (!database) return otherwise;
  try {
    return await work(database);
  } catch (error) {
    if (!(error instanceof LocalError && OUTDATED_CODES.includes(error.code))) throw error;
    reload();
    // หน้านี้กำลังถูกแทนที่ จึงไม่ให้งานเดิมทำต่อ
    return new Promise<never>(() => {});
  }
}

export const deviceStore = {
  /** ฐานเดียวที่ทั้งแอปใช้ร่วมกัน ห้ามปิดหรือเปิดซ้ำเอง */
  database: open,

  /** เครื่องที่มีฐานข้อมูลอยู่ในเบราว์เซอร์นี้ `null` คือต้องจับคู่ก่อนขาย */
  deviceId: () =>
    withDevice<string | null>(null, async (database) => (await database.requireDevice()).deviceId),

  access: () =>
    withDevice<{ profile: DeviceProfile | null; revoked: boolean }>(
      { profile: null, revoked: false },
      async (database) => {
        const { profile, revoked } = await readDeviceAccess(database);
        // แอปรุ่นอื่นอาจบันทึกไว้คนละรูปแบบ
        const result = deviceProfileSchema.safeParse(profile);
        return { profile: result.success ? result.data : null, revoked };
      },
    ),

  /** ตรวจก่อนใช้รหัสจับคู่ เพราะรหัสใช้ได้ครั้งเดียวและเครื่องเดิมจะถูกถอดทันที */
  async requireReady(): Promise<void> {
    if (!isBrowserSafe()) throw new LocalError('browser_outdated');
    await open();
    const { usageBytes, quotaBytes } = await storageStatus();
    if (quotaBytes !== undefined && quotaBytes - (usageBytes ?? 0) < MINIMUM_FREE_BYTES) {
      throw new LocalError('storage_full');
    }
  },

  /** เริ่มใช้เครื่องที่เพิ่งจับคู่ ฐานของเครื่องเดิมและงานที่ยังไม่ส่งยังอยู่ */
  async enroll(device: Enrolled): Promise<void> {
    const previous = await open();
    try {
      const database = await enrollDevice(device, { onOutdated: reload });
      opening = Promise.resolve(database);
      previous?.close();
    } catch (error) {
      // ร้านหรือจุดเดิมต้องไม่ถูกแสดงต่อ แม้เปลี่ยนเครื่องไม่สำเร็จ
      if (previous) await forgetDeviceAccess(previous).catch(() => {});
      throw error;
    }
  },

  saveProfile: (profile: DeviceProfile) =>
    withDevice(undefined, (database) => saveDeviceProfile(database, profile)),
  markRevoked: () => withDevice(undefined, markDeviceRevoked),
  /** เซิร์ฟเวอร์ไม่รู้จักเครื่องนี้แล้ว */
  forget: () => withDevice(undefined, forgetDeviceAccess),

  attempts: (staffId: string) =>
    withDevice(
      NO_ATTEMPTS,
      async (database) => (await readDeviceAccess(database)).pinAttempts[staffId] ?? NO_ATTEMPTS,
    ),
  /** คืนค่าก่อนแก้ */
  changeAttempts: (staffId: string, next: (attempts: PinAttempts) => PinAttempts) =>
    withDevice(NO_ATTEMPTS, (database) => changePinAttempts(database, staffId, next)),

  ownerMustEnd: () => localStorage.getItem(OWNER_MUST_END_KEY) === 'true',
  setOwnerMustEnd: (value: boolean) => localStorage.setItem(OWNER_MUST_END_KEY, String(value)),
};
