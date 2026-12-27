import type { Table } from 'dexie';
import { Dexie } from 'dexie';
import { DeviceDatabase, PRACTICE_ID, PRACTICE_NAME } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';
import { saleTimeIso } from './sale-clock.ts';

/** แท็บที่ลองขายถือไว้จนจบ ปิดแท็บแล้วเบราว์เซอร์คืนให้เอง */
const LOCK_NAME = 'pos-practice';
/** รอแท็บที่กำลังจบการลองลบฐานให้เสร็จก่อนบอกว่ามีแท็บอื่นใช้อยู่ */
const WAIT_MS = 3000;

/** ข้อมูลที่หน้าขายใช้ ไม่คัดลอกงาน บิลที่ทำค้าง เลขเอกสาร และสต๊อก */
const COPIED_TABLES = [
  'shops',
  'taxProfiles',
  'registers',
  'staff',
  'categories',
  'products',
  'productBarcodes',
  'modifierGroups',
  'modifiers',
  'productModifierGroups',
] as const;

export type Practice = {
  database: DeviceDatabase;
  /** ลบฐานลองขาย เรียกซ้ำได้ */
  end: () => void;
};

/** รับข้อมูลร้านครบและมีสินค้าให้ลองขายแล้ว */
export function canPractice(real: DeviceDatabase): Promise<boolean> {
  return withLocalErrors(() =>
    real.transaction('r', real.state, real.products, async () => {
      await real.requireDevice();
      const pull = await real.readState('pull');
      return pull?.complete === true && (await real.products.count()) > 0;
    }),
  );
}

/** อ่านจากฐานจริงอย่างเดียว */
async function readReal(real: DeviceDatabase) {
  const tables = COPIED_TABLES.map((name): Table => real.table(name));
  return real.transaction('r', [real.state, ...tables], async () => {
    const device = await real.requireDevice();
    const pull = await real.readState('pull');
    const context = await real.readState('context');
    if (!pull?.complete || !context) throw new LocalError('invalid_data');
    const rows = new Map<string, unknown[]>();
    for (const table of tables) rows.set(table.name, await table.toArray());
    return { device, pull, context, rows };
  });
}

async function create(real: DeviceDatabase, sellerId: string): Promise<DeviceDatabase> {
  const { device, pull, context, rows } = await readReal(real);
  const practice = new DeviceDatabase(PRACTICE_ID);
  try {
    await practice.transaction('rw', practice.tables, async () => {
      for (const [name, copied] of rows) await practice.table(name).bulkAdd(copied);
      // QR เป็นของจริง สแกนแล้วเงินออกจริง
      await practice.shops.toCollection().modify((shop) => {
        delete shop.settings.promptpay;
        // บิลทดสอบไม่ใช้โต๊ะ
        delete shop.modules.tables;
      });
      await practice.staff.toCollection().modify({ pinHash: '' });
      await practice.writeState('device', device);
      await practice.writeState('pull', pull);
      await practice.writeState('context', {
        ...context,
        docSeries: [{ id: crypto.randomUUID(), docType: 'receipt', prefix: 'TEST' }],
        // ค่าสมาชิกหมดก็ลองได้ เพราะไม่ใช่บิลจริง
        entitlement: null,
      });
      await practice.writeState('shift', {
        id: crypto.randomUUID(),
        openedBy: sellerId,
        openedAt: saleTimeIso(),
        openingFloatSatang: 0,
      });
    });
    return practice;
  } catch (error) {
    await practice.delete().catch(() => {});
    throw error;
  }
}

/** สร้างฐานลองขายจากข้อมูลร้านในเครื่อง ตัวส่งไม่รู้จักฐานนี้ (ADR E2-01) */
export function startPractice(real: DeviceDatabase, sellerId: string): Promise<Practice> {
  return withLocalErrors(
    () =>
      new Promise<Practice>((resolve, reject) => {
        const waiting = new AbortController();
        const timer = setTimeout(() => waiting.abort(), WAIT_MS);
        navigator.locks
          .request(LOCK_NAME, { signal: waiting.signal }, async () => {
            clearTimeout(timer);
            await Dexie.delete(PRACTICE_NAME);
            const database = await create(real, sellerId);
            await new Promise<void>((end) => resolve({ database, end }));
            // ลบไม่สำเร็จก็ไม่เป็นไร ลบใหม่ตอนเปิดแอปหรือเริ่มลองครั้งถัดไป
            await database.delete();
          })
          .catch((error) =>
            reject(waiting.signal.aborted ? new LocalError('practice_elsewhere') : error),
          );
      }),
  );
}

/** ลบฐานที่ค้างจากการปิดแอปกลางคัน ไม่แตะของแท็บที่กำลังลองอยู่ */
export async function removeLeftPractice(): Promise<void> {
  await navigator.locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
    if (lock) await Dexie.delete(PRACTICE_NAME);
  });
}
