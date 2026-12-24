import { Dexie } from 'dexie';
import { AppDatabase, DeviceDatabase, databaseName, type EnrolledDevice } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';

type OpenOptions = {
  /** แอปรุ่นใหม่ในอีกแท็บขอปรับโครงข้อมูล แท็บนี้ใช้ฐานข้อมูลต่อไม่ได้ ต้องโหลดหน้าใหม่ */
  onOutdated?: () => void;
};

async function withAppDatabase<T>(work: (app: AppDatabase) => PromiseLike<T>): Promise<T> {
  const app = new AppDatabase();
  try {
    return await work(app);
  } finally {
    app.close();
  }
}

async function open(deviceId: string, { onOutdated }: OpenOptions): Promise<DeviceDatabase> {
  const database = new DeviceDatabase(deviceId);
  database.on('versionchange', () => {
    database.close({ disableAutoOpen: true });
    onOutdated?.();
    // หยุดตัวจัดการเดิมของ Dexie ซึ่งจะเปิดฐานข้อมูลให้ใหม่เองในรุ่นเก่า
    return false;
  });
  await database.open();
  return database;
}

/**
 * เปิดฐานของเครื่องที่เพิ่งจับคู่ แล้วเปลี่ยนมาใช้เครื่องนั้น
 * ฐานของเครื่องเดิมยังอยู่ครบ รวมถึงงานที่ยังไม่ส่ง
 */
export function enrollDevice(
  device: EnrolledDevice,
  options: OpenOptions = {},
): Promise<DeviceDatabase> {
  return withLocalErrors(async () => {
    const database = await open(device.deviceId, options);
    try {
      await database.transaction('rw', database.state, async () => {
        const existing = await database.readState('device');
        if (existing && existing.shopId !== device.shopId) {
          throw new LocalError('enrollment_conflict');
        }
        const { deviceId, shopId, branchId, registerId } = device;
        await database.writeState('device', { deviceId, shopId, branchId, registerId });
      });
      await withAppDatabase((app) => app.current.put({ key: 'device', deviceId: device.deviceId }));
    } catch (error) {
      database.close();
      throw error;
    }
    // ถูกปฏิเสธได้โดยไม่ถือว่าผิดพลาด ดูผลได้จาก storageStatus
    await navigator.storage?.persist?.().catch(() => false);
    return database;
  });
}

/** คืน `null` เมื่อยังไม่ได้จับคู่ หรือข้อมูลในเครื่องถูกล้าง จึงต้องจับคู่ใหม่ */
export function openCurrentDevice(options: OpenOptions = {}): Promise<DeviceDatabase | null> {
  return withLocalErrors(async () => {
    const current = await withAppDatabase((app) => app.current.get('device'));
    if (!current) return null;
    if (!(await Dexie.exists(databaseName(current.deviceId)))) return null;
    const database = await open(current.deviceId, options);
    if (await database.readState('device')) return database;
    database.close();
    return null;
  });
}

export type StorageStatus = {
  /** เบราว์เซอร์รับปากว่าจะไม่ล้างข้อมูลเองเมื่อพื้นที่ใกล้เต็ม */
  persisted: boolean;
  usageBytes: number | undefined;
  quotaBytes: number | undefined;
};

export async function storageStatus(): Promise<StorageStatus> {
  const [persisted, estimate] = await Promise.all([
    navigator.storage?.persisted?.() ?? false,
    navigator.storage?.estimate?.() ?? {},
  ]);
  return { persisted, usageBytes: estimate.usage, quotaBytes: estimate.quota };
}
