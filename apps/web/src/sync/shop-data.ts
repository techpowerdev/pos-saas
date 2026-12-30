import { type PullResponse, pullResponseSchema } from '@pos/core';
import { liveQuery } from 'dexie';
import { countUntil, readRecord } from './contact.ts';
import type { DeviceDatabase } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';

type ArchivableTable = {
  [Name in keyof PullResponse]: PullResponse[Name] extends { archivedAt: string | null }[]
    ? Name
    : never;
}[keyof PullResponse];

const KEYED_TABLES = [
  'branches',
  'registers',
  'staff',
  'categories',
  'products',
  'productBarcodes',
  'modifierGroups',
  'modifiers',
  'diningTables',
] as const satisfies readonly ArchivableTable[];

export type PullProgress = {
  /** ดึงชุดถัดไปโดยส่งเลขนี้เป็น `from` */
  cursor: number;
  /** เคยได้ข้อมูลครบแล้ว จึงพร้อมขาย */
  complete: boolean;
};

/** เพิ่มเมื่อแอปเก็บช่องหรือตารางใหม่ เช่น `isDefault` และ `diningTables` เครื่องที่อัปเดตแอปจะดึงข้อมูลร้านใหม่ทั้งหมดหนึ่งครั้ง */
const ROWS_VERSION = 3;

/** แถวที่แอปรุ่นก่อนเก็บไว้ยังขายต่อได้ระหว่างดึงใหม่ `complete` จึงคงเดิม */
async function readProgress(database: DeviceDatabase): Promise<PullProgress> {
  const saved = await database.readState('pull');
  const cursor = saved?.rowsVersion === ROWS_VERSION ? saved.cursor : 0;
  return { cursor, complete: saved?.complete ?? false };
}

/**
 * เซิร์ฟเวอร์ถูกกู้ย้อน ครั้งถัดไปต้องขอทุกอย่างใหม่ ของเดิมยังใช้ขายต่อได้จนกว่าจะได้ครบ
 * เรียกใน transaction ที่ตรวจเครื่องแล้ว จดลงเครื่องเพราะแอปอาจปิดก่อนได้ขอ
 */
export async function markRestart(
  database: DeviceDatabase,
  restoreId?: string | null,
): Promise<void> {
  const pull = await database.readState('pull');
  if (pull) {
    const known = restoreId === undefined ? {} : { restoreId };
    await database.writeState('pull', { ...pull, cursor: 0, ...known });
  }
  await database.state.delete('pullSeen');
  await database.writeState('stockRecheck', true);
  await database.writeState('ticketRecheck', true);
  await database.writeState('previousRecheck', true);
}

export const restartPull = (database: DeviceDatabase): Promise<void> =>
  withLocalErrors(() =>
    database.transaction('rw', database.state, async () => {
      await database.requireActiveDevice();
      await markRestart(database);
    }),
  );

/** ความคืบหน้าของการรับข้อมูลร้านลงเครื่อง */
export function readPullProgress(database: DeviceDatabase): Promise<PullProgress> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, async () => {
      await database.requireDevice();
      return readProgress(database);
    }),
  );
}

/** ต้องเรียกก่อนเขียนทับแถวร้าน */
async function keepFirstShopName(database: DeviceDatabase, { shops }: PullResponse) {
  const before = await database.shops.toCollection().first();
  const isRenamed = before && shops.some(({ name }) => name !== before.name);
  if (isRenamed && (await database.readState('firstShopName')) === undefined) {
    await database.writeState('firstShopName', before.name);
  }
}

const keyText = (key: unknown) => JSON.stringify(key);

/** รวมรหัสแถวของหน้านี้ เมื่อได้หน้าสุดท้ายจึงลบแถวในเครื่องที่เซิร์ฟเวอร์ไม่มี เช่น สินค้าที่หายไปกับการกู้ */
async function deleteUnseen(database: DeviceDatabase, page: PullResponse): Promise<void> {
  const seen = page.from === 0 ? {} : await database.readState('pullSeen');
  // ดึงเฉพาะที่เปลี่ยน แถวที่ไม่อยู่ในคำตอบจึงยังใช้อยู่
  if (!seen) return;
  const keys: Record<string, unknown[]> = {
    shops: page.shops.map(({ id }) => id),
    taxProfiles: page.taxProfiles.map(({ id }) => id),
    productModifierGroups: page.productModifierGroups.map(({ productId, groupId }) => [
      productId,
      groupId,
    ]),
  };
  for (const name of KEYED_TABLES) keys[name] = page[name].map(({ id }) => id);
  const all = Object.fromEntries(
    Object.entries(keys).map(([name, added]) => [
      name,
      [...(seen[name] ?? []), ...added.map(keyText)],
    ]),
  );
  if (page.hasMore) return database.writeState('pullSeen', all);
  for (const [name, known] of Object.entries(all)) {
    const isKnown = new Set(known);
    const table = database.table(name);
    const stored = await table.toCollection().primaryKeys();
    await table.bulkDelete(stored.filter((key) => !isKnown.has(keyText(key))));
  }
  await database.state.delete('pullSeen');
}

/**
 * บันทึกข้อมูลร้านหนึ่งชุดพร้อมตำแหน่งที่ดึงถึงในครั้งเดียว
 * ถ้าชุดนี้ไม่ได้ต่อจากที่เครื่องมี เช่น อีกแท็บรับไปแล้ว จะไม่บันทึกและคืนตำแหน่งปัจจุบัน
 * คืนตำแหน่งที่ถอยหลังเมื่อเซิร์ฟเวอร์ถูกกู้ย้อน ต้องดึงใหม่ตั้งแต่ต้น
 */
export function applyPull(database: DeviceDatabase, response: unknown): Promise<PullProgress> {
  return withLocalErrors(async () => {
    const parsed = pullResponseSchema.safeParse(response);
    if (!parsed.success) throw new LocalError('invalid_data', { cause: parsed.error });
    const page = parsed.data;

    const tables = [
      database.state,
      database.shops,
      database.taxProfiles,
      database.productModifierGroups,
      ...KEYED_TABLES.map((name) => database.table(name)),
    ];
    return database.transaction('rw', tables, async () => {
      const device = await database.requireActiveDevice();
      if (page.shopId !== device.shopId) throw new LocalError('wrong_shop');
      if (page.deviceId !== device.deviceId) throw new LocalError('wrong_device');
      const current = await readProgress(database);
      if (page.from !== current.cursor) return current;
      // เซิร์ฟเวอร์รุ่นเก่าไม่บอกรหัสการกู้
      const { restoreId = null } = (await database.readState('pull')) ?? {};
      if (page.from > 0 && page.restoreId !== undefined && page.restoreId !== restoreId) {
        await markRestart(database, page.restoreId);
        return { ...current, cursor: 0 };
      }

      await keepFirstShopName(database, page);
      await database.shops.bulkPut(page.shops);
      await database.taxProfiles.bulkPut(page.taxProfiles);
      for (const name of KEYED_TABLES) {
        const table = database.table(name);
        const rows: { id: string; archivedAt: string | null }[] = page[name];
        await table.bulkPut(rows.filter((row) => row.archivedAt === null));
        await table.bulkDelete(rows.filter((row) => row.archivedAt !== null).map((row) => row.id));
      }
      const links = page.productModifierGroups;
      await database.productModifierGroups.bulkPut(links.filter((row) => row.archivedAt === null));
      await database.productModifierGroups.bulkDelete(
        links
          .filter((row) => row.archivedAt !== null)
          .map((row): [string, string] => [row.productId, row.groupId]),
      );

      await deleteUnseen(database, page);

      // ขายไม่ได้ถ้าไม่รู้เวลาตัดวันหรือสถานะ VAT จึงไม่ถือว่าครบแม้เซิร์ฟเวอร์บอกว่าหมดแล้ว
      if (!page.hasMore) {
        const counts = [await database.shops.count(), await database.taxProfiles.count()];
        if (counts.includes(0)) throw new LocalError('invalid_data');
      }

      const next = { cursor: page.to, complete: current.complete || !page.hasMore };
      const now = Date.now();
      const saved = await readRecord(database, now);
      let record = saved;
      const context = await database.readState('context');
      if (!context || Date.parse(page.serverTime) >= Date.parse(context.serverTime)) {
        await database.writeState('context', { ...page.context, serverTime: page.serverTime });
        // การดึงไม่ใช่การส่ง จำนวนวันที่ไม่ได้ต่อเน็ตจึงนับต่อ แก้เฉพาะเวลาเซิร์ฟเวอร์
        record = { ...countUntil(record, now), serverMs: Date.parse(page.serverTime) };
      }
      await database.writeState('pull', {
        ...next,
        rowsVersion: ROWS_VERSION,
        restoreId: page.restoreId ?? restoreId,
      });
      if (page.quarantined !== undefined && page.quarantined !== record.quarantined) {
        record = { ...record, quarantined: page.quarantined };
      }
      if (record !== saved) await database.writeState('sync', record);
      return next;
    });
  });
}

/** สินค้าและตัวเลือกทั้งหมดที่ยังไม่เลิกขาย รวมสินค้าที่หมดชั่วคราว */
export function readCatalog(database: DeviceDatabase) {
  const { categories, products, productBarcodes, modifierGroups, modifiers } = database;
  const links = database.productModifierGroups;
  const tables = [
    database.state,
    categories,
    products,
    productBarcodes,
    modifierGroups,
    modifiers,
    links,
  ];
  return withLocalErrors(() =>
    database.transaction('r', tables, async () => {
      await database.requireDevice();
      return {
        categories: await categories.toArray(),
        products: await products.toArray(),
        productBarcodes: await productBarcodes.toArray(),
        modifierGroups: await modifierGroups.toArray(),
        modifiers: await modifiers.toArray(),
        productModifierGroups: await links.toArray(),
      };
    }),
  );
}

/** พนักงานที่ยังทำงานอยู่ */
export function readStaff(database: DeviceDatabase) {
  return withLocalErrors(() =>
    database.transaction('r', database.state, database.staff, async () => {
      await database.requireDevice();
      return database.staff.toArray();
    }),
  );
}

/** ร้าน สถานะ VAT จุดคิดเงิน อัตราภาษี ชุดเลขเอกสาร และสิทธิ์ใช้งาน */
export function readShop(database: DeviceDatabase) {
  const { state, shops, taxProfiles, branches, registers } = database;
  return withLocalErrors(() =>
    database.transaction('r', [state, shops, taxProfiles, branches, registers], async () => ({
      device: await database.requireDevice(),
      shop: await shops.toCollection().first(),
      taxProfiles: await taxProfiles.toArray(),
      branches: await branches.toArray(),
      registers: await registers.toArray(),
      context: await database.readState('context'),
    })),
  );
}

/**
 * เรียก `onChange` ทันทีหนึ่งครั้ง และทุกครั้งที่ข้อมูลร้านในเครื่องเปลี่ยน รวมถึงจากแท็บอื่น
 * การดึงที่ไม่มีอะไรใหม่ไม่นับ คืนฟังก์ชันสำหรับหยุด
 */
export function watchShopData(
  database: DeviceDatabase,
  onChange: () => void,
  onError: () => void,
): () => void {
  let known: string | undefined;
  const watching = liveQuery(async () => {
    const pull = await database.readState('pull');
    const context = await database.readState('context');
    return JSON.stringify([pull, context?.vatRates, context?.docSeries]);
  }).subscribe({
    next: (version) => {
      if (version === known) return;
      known = version;
      onChange();
    },
    error: onError,
  });
  return () => watching.unsubscribe();
}
