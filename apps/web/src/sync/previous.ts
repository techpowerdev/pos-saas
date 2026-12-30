import { Dexie } from 'dexie';
import { DeviceDatabase, deviceIdOf, NO_PREVIOUS, type PreviousQueues } from './database.ts';
import { isRefused, NotFinished, pushAll } from './exchange.ts';
import { withLocalErrors } from './local-error.ts';
import { countPending } from './operations.ts';

/** lock เดียวกับที่แท็บเก่าของเครื่องนั้นใช้ จึงส่งทีละแท็บ */
export const pushLockName = (database: DeviceDatabase) => `pos-sync-push-${database.name}`;

/** ฐานของการจับคู่อื่นในเบราว์เซอร์นี้ รหัสเครื่องเป็น UUIDv7 เรียงตามชื่อจึงเก่าสุดอยู่ก่อน */
async function otherDeviceIds(current: DeviceDatabase): Promise<string[]> {
  const names = await withLocalErrors(() => Dexie.getDatabaseNames());
  return names
    .filter((name) => name !== current.name)
    .sort()
    .flatMap((name) => deviceIdOf(name) ?? []);
}

/** ปิดฐานเมื่อจบเสมอ ไม่งั้นแอปรุ่นใหม่ในอีกแท็บจะปรับโครงข้อมูลไม่ได้ */
async function withDatabase<T>(
  deviceId: string,
  work: (database: DeviceDatabase) => Promise<T>,
): Promise<T> {
  const database = new DeviceDatabase(deviceId);
  try {
    return await work(database);
  } finally {
    database.close();
  }
}

/** `null` คือไม่ใช่ฐานที่เลิกใช้แล้ว หรือส่งครบและยืนยันแล้ว */
const readQueue = (database: DeviceDatabase) =>
  withLocalErrors(async () => {
    const device = await database.readState('device');
    if (!device || !(await database.readState('replacedBy'))) return null;
    if (await database.readState('handedOver')) return null;
    const pending = await countPending(database);
    const { stuck = 0 } = (await database.readState('sync')) ?? {};
    return { shopId: device.shopId, pending, stuck: Math.min(stuck, pending) };
  });

async function saveCounts(current: DeviceDatabase, counts: PreviousQueues): Promise<void> {
  await current.transaction('rw', current.state, async () => {
    await current.requireActiveDevice();
    const saved = (await current.readState('previous')) ?? NO_PREVIOUS;
    const isSame = (Object.keys(NO_PREVIOUS) as (keyof PreviousQueues)[]).every(
      (key) => saved[key] === counts[key],
    );
    if (!isSame) await current.writeState('previous', counts);
  });
}

/** ส่งจนหมด แล้วจดว่าจบ ฐานที่ไม่มีงานก็ส่งคำขอว่าง เจ้าของจึงรู้ว่าเครื่องนั้นส่งครบ */
async function handOver(previous: DeviceDatabase): Promise<void> {
  // ถูกถอดอยู่แล้ว คำตอบนี้จึงไม่เกี่ยวกับเครื่องปัจจุบัน
  await pushAll(previous, { onRevoked: async () => {}, onRestart: () => {} }, 'replaced');
  if ((await countPending(previous)) > 0) return;
  await withLocalErrors(() => previous.writeState('handedOver', true));
}

/** เซิร์ฟเวอร์ถูกกู้ย้อน ฐานที่เคยส่งครบแล้วจึงต้องถามใหม่ว่างานยังอยู่ไหม */
async function reopenHandedOver(
  current: DeviceDatabase,
  shopId: string,
  deviceIds: readonly string[],
): Promise<void> {
  if (!(await withLocalErrors(() => current.readState('previousRecheck')))) return;
  for (const deviceId of deviceIds) {
    await withDatabase(deviceId, (previous) =>
      withLocalErrors(() =>
        previous.transaction('rw', previous.state, async () => {
          if ((await previous.readState('device'))?.shopId !== shopId) return;
          await previous.state.delete('handedOver');
        }),
      ),
    );
  }
  // จดหลังเปิดครบทุกฐาน แอปที่ปิดกลางคันจึงทำใหม่ได้
  await withLocalErrors(() => current.state.delete('previousRecheck'));
}

/**
 * ส่งงานค้างจากการจับคู่ครั้งก่อนในร้านเดียวกัน ทีละฐานจากเก่าไปใหม่ (ADR E3-01)
 * ฐานหนึ่งส่งไม่ได้ไม่ขวางฐานถัดไป โยนข้อผิดพลาดเมื่อต้องลองใหม่
 * `refused` จำเครื่องที่เซิร์ฟเวอร์ไม่ให้ส่งแทน จึงไม่ถามซ้ำจนกว่าผู้เรียกจะล้าง
 */
export async function sendPrevious(current: DeviceDatabase, refused: Set<string>): Promise<void> {
  const { shopId } = await withLocalErrors(() =>
    current.transaction('r', current.state, async () => current.requireActiveDevice()),
  );
  const deviceIds = await otherDeviceIds(current);
  let failure: unknown;
  // ฐานหนึ่งเปิดไม่ได้ ยังต้องส่งของฐานอื่น รอบหน้าลองใหม่
  await reopenHandedOver(current, shopId, deviceIds).catch((error: unknown) => {
    failure = error;
  });

  /** นับใหม่ทั้งหมดทุกครั้ง เพราะอีกแท็บอาจส่งไปแล้ว นับหรือจดไม่ได้ก็ยังต้องส่งต่อ */
  const noteCounts = async () => {
    const counts = { ...NO_PREVIOUS };
    for (const deviceId of deviceIds) {
      try {
        const queue = await withDatabase(deviceId, readQueue);
        if (!queue) continue;
        if (queue.shopId !== shopId) counts.otherShop += queue.pending;
        else if (refused.has(deviceId)) counts.refused += queue.pending;
        else {
          counts.waiting += queue.pending;
          counts.stuck += queue.stuck;
        }
      } catch (error) {
        // ฐานหนึ่งเปิดไม่ได้ ยังบอกจำนวนของฐานอื่นให้ถูก
        failure ??= error;
      }
    }
    await saveCounts(current, counts).catch((error: unknown) => {
      failure ??= error;
    });
  };

  await noteCounts();
  for (const deviceId of deviceIds) {
    if (refused.has(deviceId)) continue;
    try {
      await withDatabase(deviceId, async (previous) => {
        if ((await readQueue(previous))?.shopId !== shopId) return;
        await navigator.locks.request(pushLockName(previous), async () => {
          // อีกแท็บอาจส่งจบไประหว่างรอ
          if (await readQueue(previous)) await handOver(previous);
        });
      });
    } catch (error) {
      if (isRefused(error)) refused.add(deviceId);
      else failure ??= error;
    }
    await noteCounts();
  }
  // ห่อไว้ เพราะข้อผิดพลาดของฐานเดิมไม่ได้แปลว่าฐานปัจจุบันใช้ต่อไม่ได้
  if (failure) throw new NotFinished('ส่งงานจากการจับคู่ครั้งก่อนไม่ครบ', { cause: failure });
}
