import { Dexie } from 'dexie';
import { AppDatabase, DeviceDatabase, databaseName, type EnrolledDevice } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';
import { loadSaleClock } from './sale-clock.ts';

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

const isSameDevice = (a: EnrolledDevice, b: EnrolledDevice) =>
  a.deviceId === b.deviceId &&
  a.shopId === b.shopId &&
  a.branchId === b.branchId &&
  a.registerId === b.registerId;

/** ทำทีละแท็บ เพราะการเปลี่ยนเครื่องแตะหลายฐานข้อมูลและรวมเป็น transaction เดียวไม่ได้ */
const withDeviceLock = <T>(work: () => Promise<T>): Promise<T> =>
  withLocalErrors(() => navigator.locks.request('pos-device', work));

const readCurrentId = async () =>
  (await withAppDatabase((app) => app.current.get('device')))?.deviceId;

const writeCurrentId = (deviceId: string) =>
  withAppDatabase((app) => app.current.put({ key: 'device', deviceId }));

/** ปิดรับงานใหม่ในฐานเดิม แท็บที่ยังเปิดฐานนั้นอยู่จะบันทึกต่อไม่ได้ */
async function retire(deviceId: string, replacedBy: string): Promise<void> {
  if (!(await Dexie.exists(databaseName(deviceId)))) return;
  const old = new DeviceDatabase(deviceId);
  try {
    await old.writeState('replacedBy', replacedBy);
  } finally {
    old.close();
  }
}

/**
 * เปิดฐานของเครื่องที่เพิ่งจับคู่ แล้วเปลี่ยนมาใช้เครื่องนั้น
 * ฐานของเครื่องเดิมหยุดรับงาน แต่ยังอยู่ครบ รวมถึงงานที่ยังไม่ส่ง
 * ถ้าหยุดกลางทางหลังปิดฐานเดิม `openCurrentDevice` จะเปลี่ยนเครื่องต่อให้จบ
 */
export function enrollDevice(
  { deviceId, shopId, branchId, registerId }: EnrolledDevice,
  options: OpenOptions = {},
): Promise<DeviceDatabase> {
  const device = { deviceId, shopId, branchId, registerId };
  return withDeviceLock(async () => {
    const database = await open(deviceId, options);
    try {
      await database.transaction('rw', database.state, async () => {
        const existing = await database.readState('device');
        if (existing && !isSameDevice(existing, device)) {
          throw new LocalError('enrollment_conflict');
        }
        await database.writeState('device', device);
        await database.state.delete('replacedBy');
      });
      const previous = await readCurrentId();
      if (previous && previous !== deviceId) await retire(previous, deviceId);
      await writeCurrentId(deviceId);
      await loadSaleClock(database);
    } catch (error) {
      database.close();
      throw error;
    }
    // ไม่รอคำตอบ เพราะเบราว์เซอร์บางตัวถามผู้ใช้ก่อน ดูผลได้จาก storageStatus
    void navigator.storage?.persist?.().catch(() => false);
    return database;
  });
}

/** คืน `null` เมื่อยังไม่ได้จับคู่ หรือข้อมูลในเครื่องถูกล้าง จึงต้องจับคู่ใหม่ */
export function openCurrentDevice(options: OpenOptions = {}): Promise<DeviceDatabase | null> {
  return withDeviceLock(async () => {
    let deviceId = await readCurrentId();
    while (deviceId && (await Dexie.exists(databaseName(deviceId)))) {
      const database = await open(deviceId, options);
      const enrolled = await database.readState('device');
      const replacedBy: string | undefined = await database.readState('replacedBy');
      if (enrolled && !replacedBy) {
        await loadSaleClock(database);
        return database;
      }
      database.close();
      if (replacedBy) await writeCurrentId(replacedBy);
      deviceId = replacedBy;
    }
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
