import { type PullResponse, pullResponseSchema } from '@pos/core';
import type { DeviceDatabase } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';

type ArchivableTable = {
  [Name in keyof PullResponse]: PullResponse[Name] extends { archivedAt: string | null }[]
    ? Name
    : never;
}[keyof PullResponse];

const keyed = [
  'branches',
  'registers',
  'staff',
  'categories',
  'products',
  'productBarcodes',
  'modifierGroups',
  'modifiers',
] as const satisfies readonly ArchivableTable[];

export type PullProgress = {
  /** ดึงชุดถัดไปโดยส่งเลขนี้เป็น `from` */
  cursor: number;
  /** เคยได้ข้อมูลครบแล้ว จึงพร้อมขาย */
  complete: boolean;
};

const initialProgress: PullProgress = { cursor: 0, complete: false };

/** ความคืบหน้าของการรับข้อมูลร้านลงเครื่อง */
export function readPullProgress(database: DeviceDatabase): Promise<PullProgress> {
  return withLocalErrors(async () => (await database.readState('pull')) ?? initialProgress);
}

/**
 * บันทึกข้อมูลร้านหนึ่งชุดพร้อมตำแหน่งที่ดึงถึงในครั้งเดียว
 * ถ้าชุดนี้ไม่ได้ต่อจากที่เครื่องมี เช่น อีกแท็บรับไปแล้ว จะไม่บันทึกและคืนตำแหน่งปัจจุบัน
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
      ...keyed.map((name) => database.table(name)),
    ];
    return database.transaction('rw', tables, async () => {
      const device = await database.requireDevice();
      if (page.shopId !== device.shopId) throw new LocalError('wrong_shop');
      const current = (await database.readState('pull')) ?? initialProgress;
      if (page.from !== current.cursor) return current;

      await database.shops.bulkPut(page.shops);
      await database.taxProfiles.bulkPut(page.taxProfiles);
      for (const name of keyed) {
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

      const next = { cursor: page.to, complete: current.complete || !page.hasMore };
      await database.writeState('context', page.context);
      await database.writeState('pull', next);
      return next;
    });
  });
}

/** สินค้าและตัวเลือกทั้งหมดที่ยังไม่เลิกขาย รวมสินค้าที่หมดชั่วคราว */
export function readCatalog(database: DeviceDatabase) {
  const { categories, products, productBarcodes, modifierGroups, modifiers } = database;
  const links = database.productModifierGroups;
  const tables = [categories, products, productBarcodes, modifierGroups, modifiers, links];
  return withLocalErrors(() =>
    database.transaction('r', tables, async () => ({
      categories: await categories.toArray(),
      products: await products.toArray(),
      productBarcodes: await productBarcodes.toArray(),
      modifierGroups: await modifierGroups.toArray(),
      modifiers: await modifiers.toArray(),
      productModifierGroups: await links.toArray(),
    })),
  );
}

/** พนักงานที่ยังทำงานอยู่ */
export function readStaff(database: DeviceDatabase) {
  return withLocalErrors(() => database.staff.toArray());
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
