import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from 'pg';

const FILE_PATTERN = /^\d{4}-[a-z0-9-]+\.sql$/;
/** เลขคงที่ของระบบนี้ ใช้กันการรัน migration ซ้อนกัน */
const LOCK_KEY = 7_032_001;

/** ข้อความ คอมเมนต์ และเนื้อฟังก์ชัน ซึ่งอาจมีคำว่า BEGIN หรือ END ได้ตามปกติ */
const QUOTED_PARTS = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"[^"]*"|\$(\w*)\$[\s\S]*?\$\1\$/g;
const TRANSACTION_CONTROL = /(?:^|;)\s*(begin|start|commit|end|abort|rollback|prepare)\b/i;

type Migration = { name: string; sql: string; checksum: string };

async function readMigrations(directory: string): Promise<Migration[]> {
  const names = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  if (names.length === 0) throw new Error('ไม่พบไฟล์ migration');
  const repeated = names.find((name, i) => name.slice(0, 4) === names[i - 1]?.slice(0, 4));
  if (repeated) throw new Error(`${repeated}: เลขซ้ำกับไฟล์อื่น`);
  return Promise.all(
    names.map(async (name) => {
      if (!FILE_PATTERN.test(name)) throw new Error(`${name}: ชื่อต้องเป็นแบบ 0002-add-tables.sql`);
      // Windows อาจเปลี่ยนตัวขึ้นบรรทัดตอน checkout ลายนิ้วมือจึงต้องไม่ขึ้นกับมัน
      const sql = (await readFile(join(directory, name), 'utf8')).replaceAll('\r\n', '\n');
      if (TRANSACTION_CONTROL.test(sql.replace(QUOTED_PARTS, ' '))) {
        throw new Error(`${name}: ห้ามคุม transaction ในไฟล์ เพราะจะยกเลิกทั้งไฟล์ไม่ได้`);
      }
      return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    }),
  );
}

async function apply(client: Client, { name, sql, checksum }: Migration): Promise<void> {
  await client.query('BEGIN');
  try {
    await client.query(sql);
    await client.query('INSERT INTO meta.migrations (name, checksum) VALUES ($1, $2)', [
      name,
      checksum,
    ]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw new Error(`${name}: ${error instanceof Error ? error.message : 'ไม่สำเร็จ'}`, {
      cause: error,
    });
  }
}

/** รันไฟล์ที่ยังไม่เคยรันตามลำดับ แล้วคืนชื่อไฟล์ที่รันในครั้งนี้ */
export async function migrate(connectionString: string, directory: string): Promise<string[]> {
  const migrations = await readMigrations(directory);
  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000 });
  // การเชื่อมต่อที่หลุดระหว่างรันจะทำให้คำสั่งที่รออยู่ล้มเหลวเอง
  client.on('error', () => {});
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    // ตั้งหลังได้ล็อกของเราแล้ว เพื่อให้ตัวที่รันซ้อนรอได้ แต่ไม่รอตารางที่กำลังรับบิลนานเกินไป
    await client.query("SET lock_timeout = '5s'");
    await client.query('CREATE SCHEMA IF NOT EXISTS meta');
    await client.query(`CREATE TABLE IF NOT EXISTS meta.migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const { rows } = await client.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM meta.migrations',
    );
    const applied = new Map(rows.map((row) => [row.name, row.checksum]));

    for (const { name, checksum } of migrations) {
      if (applied.has(name) && applied.get(name) !== checksum) {
        throw new Error(`${name}: ไฟล์ถูกแก้หลังจากรันไปแล้ว ให้เพิ่มไฟล์ใหม่แทน`);
      }
    }
    const pending = migrations.filter(({ name }) => !applied.has(name));
    // ฐานใหม่กับฐานเดิมต้องรันลำดับเดียวกัน
    const latest = [...applied.keys()].sort().at(-1) ?? '';
    const late = pending.find(({ name }) => name < latest);
    if (late) throw new Error(`${late.name}: เลขต้องมากกว่า ${latest} ที่รันไปแล้ว`);
    for (const migration of pending) await apply(client, migration);
    return pending.map(({ name }) => name);
  } finally {
    await client.end();
  }
}
