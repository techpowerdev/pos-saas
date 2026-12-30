import { beforeAll, expect, it } from 'vitest';
import { compose } from './compose.ts';

const url = (database: string) => `postgres://pos:pos-local-only@127.0.0.1:5432/${database}`;
const inDb = (...args: string[]) => compose('exec', '-T', ...args);
const sql = (database: string, query: string) =>
  inDb('db', 'psql', url(database), '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', query);
const script = (name: string, database: string, file: string, ...args: string[]) =>
  inDb('-e', `DATABASE_URL=${url(database)}`, 'db', `/scripts/${name}.sh`, file, ...args);

/** จำนวนแถวและลายนิ้วมือของทุกตาราง งานที่เพิ่มตารางภายหลังจึงถูกตรวจด้วยโดยไม่ต้องแก้ชุดทดสอบ */
async function fingerprint(database: string): Promise<string> {
  const query = await sql(
    database,
    `SELECT string_agg(format(
       'SELECT %L, count(*), md5(coalesce(string_agg(t::text, E''\\n'' ORDER BY t::text COLLATE "C"), '''')) FROM %I.%I t',
       schemaname || '.' || tablename, schemaname, tablename), ' UNION ALL ' ORDER BY schemaname, tablename)
     FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')`,
  );
  return sql(database, query);
}

beforeAll(async () => {
  await sql('postgres', 'CREATE DATABASE backup_source');
  await sql(
    'backup_source',
    `CREATE SCHEMA probe;
     CREATE TABLE probe.parents (id uuid PRIMARY KEY, name text NOT NULL);
     CREATE TABLE probe.children (
       parent_id uuid NOT NULL REFERENCES probe.parents (id), line_no integer NOT NULL,
       amount bigint NOT NULL CHECK (amount >= 0), detail jsonb NOT NULL, at timestamptz NOT NULL,
       PRIMARY KEY (parent_id, line_no));
     INSERT INTO probe.parents SELECT gen_random_uuid(), 'กาแฟเย็น ชิ้นที่ ' || n FROM generate_series(1, 500) n;
     INSERT INTO probe.children
       SELECT id, n, n * 9007199254740993, jsonb_build_object('หมายเหตุ', 'หวานน้อย'), now()
       FROM probe.parents, generate_series(1, 4) n;`,
  );
  await script('backup', 'backup_source', '/tmp/pos.dump');
});

it('กู้ลงฐานใหม่แล้วข้อมูลตรงกันทุกตาราง และกฎของตารางยังอยู่', async () => {
  await sql('postgres', 'CREATE DATABASE restored');
  await script('restore', 'restored', '/tmp/pos.dump', '1');

  const restored = await fingerprint('restored');
  expect(restored).toContain('probe.children|2000|');
  expect(restored).toBe(await fingerprint('backup_source'));
  await expect(
    sql('restored', `INSERT INTO probe.children VALUES (gen_random_uuid(), 1, 1, '{}', now())`),
  ).rejects.toThrow('foreign key');
});

it('ไม่กู้ทับฐานข้อมูลที่มีข้อมูลอยู่แล้ว', async () => {
  const before = await fingerprint('backup_source');
  await expect(script('restore', 'backup_source', '/tmp/pos.dump', '1')).rejects.toThrow('ไม่ว่าง');
  expect(await fingerprint('backup_source')).toBe(before);
});

it('ไฟล์สำรองขาดกลางทาง แล้วไม่เหลือข้อมูลที่กู้มาครึ่งเดียว', async () => {
  await sql('postgres', 'CREATE DATABASE from_broken');
  await inDb('db', 'sh', '-c', 'head -c 12000 /tmp/pos.dump > /tmp/broken.dump');
  await expect(script('restore', 'from_broken', '/tmp/broken.dump', '1')).rejects.toThrow();
  expect(
    await sql('from_broken', `SELECT count(*) FROM pg_namespace WHERE nspname = 'probe'`),
  ).toBe('0');
});
