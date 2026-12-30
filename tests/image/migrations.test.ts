import { cp, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createDatabase, migrate } from '../../apps/api/src/platform/index.ts';
import { cafe, grocery, idOf, seedShop } from '../fixtures/shops.ts';
import { compose } from './compose.ts';
import { databaseUrl, queryAs } from './database.ts';

const database = 'migration_probe';
const url = databaseUrl('pos_owner', database);
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pos-migrations-'));
  await queryAs('pos', 'postgres', `DROP DATABASE IF EXISTS ${database}`);
  await queryAs('pos', 'postgres', `CREATE DATABASE ${database} OWNER pos_owner`);
});
afterEach(() => rm(directory, { recursive: true }));

const write = (name: string, sql: string) => writeFile(join(directory, name), sql);
const tables = async () =>
  (
    await queryAs<{ name: string }>(
      'pos_owner',
      database,
      `SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`,
    )
  ).map(({ name }) => name);

it('image จริงรันซ้ำแล้วไม่มีอะไรเปลี่ยน', async () => {
  expect(await compose('run', '--rm', '-T', 'migrate')).toBe('ไม่มี migration ใหม่');
});

it('image จริงสร้างฐานจากศูนย์ได้ และสร้างฐานที่สองบนเซิร์ฟเวอร์เดิมได้', async () => {
  const inside = url.replace(/@.*\//, '@db:5432/');
  const run = () =>
    compose('run', '--rm', '-T', '-e', `MIGRATION_DATABASE_URL=${inside}`, 'migrate');
  expect(await run()).toBe(
    'รันแล้ว: 0001-initial.sql, 0002-account-access.sql, 0003-sync-conflicts.sql, 0004-default-modifier.sql, 0005-quarantine-review.sql, 0006-stock-reasons.sql, 0007-membership.sql, 0008-cash-note.sql, 0009-document-shop-name.sql, 0010-legal-acceptance.sql, 0011-phone-change.sql, 0013-owner-recovery.sql, 0015-dining-tables.sql, 0016-previous-device.sql, 0017-shared-tickets.sql, 0018-move-tickets.sql, 0019-received-bytes.sql, 0020-restores.sql, 0021-stock-count.sql',
  );
  expect(await run()).toBe('ไม่มี migration ใหม่');
});

it('รันตามลำดับและรันเฉพาะไฟล์ใหม่', async () => {
  await write('0002-b.sql', 'ALTER TABLE a ADD COLUMN b integer;');
  await write('0001-a.sql', 'CREATE TABLE a (id integer);');
  expect(await migrate(url, directory)).toEqual(['0001-a.sql', '0002-b.sql']);
  await write('0003-c.sql', 'CREATE TABLE c (id integer);');
  expect(await migrate(url, directory)).toEqual(['0003-c.sql']);
});

it('ไฟล์ที่ล้มเหลวกลางทางถูกยกเลิกทั้งไฟล์ แล้วรันต่อได้หลังแก้', async () => {
  await write('0001-a.sql', 'CREATE TABLE a (id integer);');
  await write('0002-b.sql', 'CREATE TABLE b (id integer); SELECT 1/0;');
  await expect(migrate(url, directory)).rejects.toThrow('0002-b.sql');
  expect(await tables()).toEqual(['a']);
  await write('0002-b.sql', 'CREATE TABLE b (id integer);');
  expect(await migrate(url, directory)).toEqual(['0002-b.sql']);
});

it('สั่งพร้อมกันแล้วรันครั้งเดียว', async () => {
  await write('0001-a.sql', 'SELECT pg_sleep(0.5); CREATE TABLE a (id integer);');
  const results = await Promise.all([migrate(url, directory), migrate(url, directory)]);
  expect(results.flat()).toEqual(['0001-a.sql']);
});

it('ไม่ยอมรันถ้าไฟล์เก่าถูกแก้ แต่ไม่สนตัวขึ้นบรรทัดของ Windows', async () => {
  await write('0001-a.sql', 'CREATE TABLE a (\nid integer);');
  await migrate(url, directory);
  await write('0001-a.sql', 'CREATE TABLE a (\r\nid integer);');
  expect(await migrate(url, directory)).toEqual([]);
  await write('0001-a.sql', 'CREATE TABLE a (\nid bigint);');
  await expect(migrate(url, directory)).rejects.toThrow('ถูกแก้');
});

it('เลิกรอเมื่อตารางถูกใช้งานอยู่ เพื่อไม่ให้การรับบิลค้าง', async () => {
  await write('0001-a.sql', 'CREATE TABLE a (id integer);');
  await migrate(url, directory);
  const busy = queryAs('pos_owner', database, 'BEGIN; LOCK TABLE a; SELECT pg_sleep(8); COMMIT');
  await new Promise((resolve) => setTimeout(resolve, 500));
  await write('0002-b.sql', 'ALTER TABLE a ADD COLUMN b integer;');
  await expect(migrate(url, directory)).rejects.toThrow('lock timeout');
  await busy;
});

it('ไฟล์ที่ใช้เวลานานกว่าเพดานของ API รันจนจบ', async () => {
  await write('0001-a.sql', 'SELECT pg_sleep(11); CREATE TABLE a (id integer);');
  expect(await migrate(url, directory)).toEqual(['0001-a.sql']);
});

it.each(['COMMIT', 'select 1; rollback', '-- ข้อความ\nBEGIN'])(
  'ไม่รับไฟล์ที่คุม transaction เอง: %s',
  async (sql) => {
    await write('0001-a.sql', `CREATE TABLE a (id integer);\n${sql};`);
    await expect(migrate(url, directory)).rejects.toThrow('ห้ามคุม transaction');
    expect(await tables()).toEqual([]);
  },
);

it('ไม่รับเลขซ้ำหรือเลขย้อนหลัง', async () => {
  await write('0002-b.sql', 'CREATE TABLE b (id integer);');
  await migrate(url, directory);
  await write('0001-late.sql', 'CREATE TABLE late (id integer);');
  await expect(migrate(url, directory)).rejects.toThrow('0001-late.sql');
  await rm(join(directory, '0001-late.sql'));
  await write('0002-c.sql', 'CREATE TABLE c (id integer);');
  await expect(migrate(url, directory)).rejects.toThrow('เลขซ้ำ');
});

it('0009 เติมชื่อร้านให้เอกสารเก่าทุกใบ และ API รุ่นก่อนยังบันทึกต่อได้', async () => {
  const source = new URL('../../apps/api/migrations/', import.meta.url);
  const file = '0009-document-shop-name.sql';
  const files = (await readdir(source)).filter((name) => name < file);
  for (const name of files) await cp(new URL(name, source), join(directory, name));
  await migrate(url, directory);
  const app = createDatabase(databaseUrl('pos_app', database), () => {});
  const names = () =>
    queryAs('pos', database, 'SELECT DISTINCT shop_id, shop_name FROM pos.documents ORDER BY 1');
  const named = (shop: typeof cafe) => ({ shop_id: idOf(shop, 'shop'), shop_name: shop.name });
  try {
    // ข้อมูลทดสอบบันทึกเอกสารโดยไม่ใส่ชื่อ เหมือน API รุ่นก่อน
    await app.withShop(idOf(cafe, 'shop'), (tx) => seedShop(tx, cafe));
    await cp(new URL(file, source), join(directory, file));
    expect(await migrate(url, directory)).toEqual([file]);
    expect(await names()).toEqual([named(cafe)]);
    await app.withShop(idOf(grocery, 'shop'), (tx) => seedShop(tx, grocery));
    expect(await names()).toEqual([named(cafe), named(grocery)]);
  } finally {
    await app.close();
  }
});

it('0021 จดเวลานับเดิมโดยยอดไม่เปลี่ยน และ API รุ่นก่อนยังนับต่อได้', async () => {
  const source = new URL('../../apps/api/migrations/', import.meta.url);
  const file = '0021-stock-count.sql';
  const files = (await readdir(source)).filter((name) => name < file);
  for (const name of files) await cp(new URL(name, source), join(directory, name));
  await migrate(url, directory);
  const app = createDatabase(databaseUrl('pos_app', database), () => {});
  const shopId = idOf(cafe, 'shop');
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 25, 5, minute)).toISOString();
  /** เหมือนที่ API รุ่นก่อนเขียน */
  const add = (reason: string, delta: number, minute: number) =>
    app.withShop(shopId, (tx) =>
      tx.query(
        `INSERT INTO pos.stock_movements
           (shop_id, id, branch_id, product_id, delta_milli, reason, source_id, note, staff_id, occurred_at)
         SELECT $1, i, $2, $3, $4, $5, i, 'สมมติ', $6, $7 FROM gen_random_uuid() AS i`,
        [
          shopId,
          idOf(cafe, 'branch'),
          idOf(cafe, 'product'),
          delta,
          reason,
          idOf(cafe, 'owner'),
          at(minute),
        ],
      ),
    );
  const onHand = async () => {
    const [row] = await queryAs<{ qty: number }>(
      'pos',
      database,
      `SELECT on_hand_milli::int AS qty FROM pos.stock_balances WHERE shop_id = $1 AND product_id = $2`,
      [shopId, idOf(cafe, 'product')],
    );
    return row?.qty;
  };
  try {
    await app.withShop(shopId, (tx) => seedShop(tx, cafe));
    await add('count', -3000, 10);
    await app.withShop(shopId, (tx) =>
      tx.query(
        `INSERT INTO pos.audit_logs (shop_id, id, action, entity, after, occurred_at)
         VALUES ($1, gen_random_uuid(), 'stock.count', 'stock_movement', $2, $3)`,
        [shopId, JSON.stringify({ product_id: idOf(cafe, 'product') }), at(10)],
      ),
    );
    const before = await onHand();
    await cp(new URL(file, source), join(directory, file));
    expect(await migrate(url, directory)).toEqual([file]);
    expect(await onHand()).toBe(before);

    await add('sale', -1000, 5);
    expect(await onHand()).toBe(before);
    await add('sale', -1000, 15);
    await add('count', 2000, 20);
    expect(await onHand()).toBe((before ?? 0) + 1000);
    await expect(add('sale', 0, 25)).rejects.toThrow('delta_milli');
  } finally {
    await app.close();
  }
});
