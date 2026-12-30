import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withShop } from '../../apps/api/src/platform/database.ts';
import { createDatabase, type Database } from '../../apps/api/src/platform/index.ts';
import {
  type Bill,
  cafe,
  grocery,
  idOf,
  insert,
  insertBill,
  insertBillLine,
  insertRefund,
  insertRefundLine,
  seedBilling,
  seedDiningTable,
  seedShop,
  seedTicket,
} from '../fixtures/shops.ts';
import { compose } from './compose.ts';
import { connect, databaseUrl, queryAs, type Role } from './database.ts';

const cafeId = idOf(cafe, 'shop');
const groceryId = idOf(grocery, 'shop');
const openDatabases: Database[] = [];

function open(role: Role, name = 'pos'): Database {
  const database = createDatabase(databaseUrl(role, name), () => {});
  openDatabases.push(database);
  return database;
}

type Table = { name: string; key: string; columns: string };
const listTables = (database: string) =>
  queryAs<Table>(
    'pos',
    database,
    `SELECT c.relname AS name, CASE c.relname WHEN 'shops' THEN 'id' ELSE 'shop_id' END AS key,
            string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) AS columns
     FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE c.relnamespace = 'pos'::regnamespace AND c.relkind IN ('r', 'p')
       AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
     GROUP BY c.oid, c.relname ORDER BY c.relname`,
  );

type Fingerprint = { name: string; rows: string; hash: string | null };
/** จำนวนแถวและลายนิ้วมือของทุกตาราง */
async function fingerprint(database: string): Promise<Fingerprint[]> {
  const tables = await queryAs<{ name: string }>(
    'pos',
    database,
    `SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
     WHERE schemaname IN ('pos', 'auth', 'ref', 'meta') ORDER BY 1`,
  );
  const parts = tables.map(
    ({ name }) =>
      `SELECT '${name}' AS name, count(*) AS rows, md5(string_agg(t::text, E'\\n' ORDER BY t::text COLLATE "C")) AS hash FROM ${name} t`,
  );
  return queryAs('pos', database, `${parts.join(' UNION ALL ')} ORDER BY name`);
}

beforeAll(async () => {
  const app = open('pos_app');
  const billing = await connect('pos_billing');
  for (const shop of [cafe, grocery]) {
    await app.withShop(idOf(shop, 'shop'), async (tx) => {
      await seedShop(tx, shop);
      await seedDiningTable(tx, shop);
      await seedTicket(tx, shop);
    });
    await seedBilling(billing, shop);
  }
  await billing.end();

  const url = (database: string) => databaseUrl('pos_owner', database).replace(/:\d+\//, ':5432/');
  const script = (name: string, database: string, ...args: string[]) =>
    compose(
      'exec',
      '-T',
      '-e',
      `DATABASE_URL=${url(database)}`,
      'db',
      `/scripts/${name}.sh`,
      '/tmp/tenant.dump',
      ...args,
    );
  await queryAs('pos', 'postgres', 'CREATE DATABASE tenant_restored OWNER pos_owner');
  await script('backup', 'pos');
  await script('restore', 'tenant_restored', '1');
});

afterAll(() => Promise.all(openDatabases.map((database) => database.close())));

it('กู้จากสำเนาสำรองแล้วข้อมูลตรงกันทุกตาราง', async () => {
  const restored = await fingerprint('tenant_restored');
  expect(restored).toHaveLength(40 + 13 + 2 + 1);
  // สคริปต์กู้เพิ่มบันทึกการกู้ในฐานใหม่หนึ่งแถว
  const isRestoreLog = ({ name }: Fingerprint) => name === 'ref.restores';
  expect(restored.find(isRestoreLog)?.rows).toBe('1');
  const withoutLog = (tables: Fingerprint[]) => tables.filter((table) => !isRestoreLog(table));
  expect(withoutLog(restored)).toEqual(withoutLog(await fingerprint('pos')));
});

describe.each(['pos', 'tenant_restored'])('แยกข้อมูลร้านในฐาน %s', (name) => {
  let app: Database;
  let tables: Table[];
  beforeAll(async () => {
    app = open('pos_app', name);
    tables = await listTables(name);
  });

  it('ทุกตารางมีข้อมูลทดสอบของทั้งสองร้าน', async () => {
    expect(tables).toHaveLength(40);
    for (const { name: table, key } of tables) {
      const [row] = await queryAs<{ shops: number }>(
        'pos',
        name,
        `SELECT count(DISTINCT ${key})::int AS shops FROM pos.${table}
         WHERE ${key} = ANY($1)`,
        // ชุดทดสอบอื่นสร้างร้านของตัวเองในฐานเดียวกัน
        [[idOf(cafe, 'shop'), idOf(grocery, 'shop')]],
      );
      expect(row?.shops, `${table} ไม่มีข้อมูลใน tests/fixtures`).toBe(2);
    }
  });

  it('อ่านได้เฉพาะร้านตัวเองทุกตาราง', async () => {
    await app.withShop(cafeId, async (tx) => {
      for (const { name: table, key } of tables) {
        const { rows } = await tx.query(`SELECT DISTINCT ${key} AS shop FROM pos.${table}`);
        expect(rows, table).toEqual([{ shop: cafeId }]);
      }
    });
  });

  it('เพิ่มแถวในนามร้านอื่นไม่ได้ทุกตาราง', async () => {
    for (const { name: table, key, columns } of tables) {
      const [other] = await queryAs<{ row: unknown }>(
        'pos',
        name,
        `SELECT to_jsonb(t) AS row FROM pos.${table} t WHERE ${key} = $1`,
        [groceryId],
      );
      const attempt = app.withShop(cafeId, (tx) =>
        tx.query(
          `INSERT INTO pos.${table} (${columns})
           SELECT ${columns} FROM jsonb_populate_record(NULL::pos.${table}, $1)`,
          [JSON.stringify(other?.row)],
        ),
      );
      await expect(attempt, table).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('แก้ ย้าย หรือลบแถวข้ามร้านไม่ได้ทุกตาราง', async () => {
    const before = await fingerprint(name);
    for (const { name: table, key } of tables) {
      // ตารางที่เพิ่มได้อย่างเดียวจะถูกปฏิเสธ ส่วนตารางที่แก้ได้ต้องไม่เจอแถวของร้านอื่น
      const changed = await app
        .withShop(cafeId, (tx) =>
          tx.query(`UPDATE pos.${table} SET ${key} = ${key} WHERE ${key} = $1`, [groceryId]),
        )
        .then(
          ({ rowCount }) => rowCount,
          (error) => error.code,
        );
      expect([0, '42501'], table).toContain(changed);
      const forbidden = [
        `UPDATE pos.${table} SET ${key} = '${groceryId}' WHERE ${key} = '${cafeId}'`,
        `DELETE FROM pos.${table} WHERE ${key} = '${groceryId}'`,
      ];
      for (const sql of forbidden) {
        await expect(
          app.withShop(cafeId, (tx) => tx.query(sql)),
          sql,
        ).rejects.toMatchObject({ code: '42501' });
      }
    }
    expect(await fingerprint(name)).toEqual(before);
  });

  it('ไม่ระบุร้านแล้วอ่านได้ 0 แถวและเขียนไม่ได้', async () => {
    const client = await connect('pos_app', name);
    try {
      for (const { name: table } of tables) {
        const { rows } = await client.query(`SELECT 1 FROM pos.${table}`);
        expect(rows, table).toEqual([]);
      }
      await expect(
        client.query(`INSERT INTO pos.categories (shop_id, id, name) VALUES ($1, $2, 'x')`, [
          cafeId,
          randomUUID(),
        ]),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.end();
    }
  });
});

describe('โครงของทุกตาราง', () => {
  it('เปิดการกั้นร้าน และให้ API มีกฎเดียวคือกฎของร้านตัวเอง', async () => {
    const rows = await queryAs<{ name: string; enabled: boolean; policies: string[] }>(
      'pos',
      'pos',
      `SELECT c.relname AS name, c.relrowsecurity AS enabled,
              ARRAY(SELECT p.polname::text FROM pg_policy p WHERE p.polrelid = c.oid
                    AND p.polroles && ARRAY[0::oid, 'pos_app'::regrole::oid]) AS policies
       FROM pg_class c WHERE c.relnamespace = 'pos'::regnamespace AND c.relkind IN ('r', 'p')`,
    );
    expect(rows.filter((row) => !row.enabled || row.policies.join() !== 'tenant')).toEqual([]);
  });

  it('ไม่มี view เพราะ view ปกติใช้สิทธิ์ของเจ้าของและข้ามการกั้นร้าน', async () => {
    const views = await queryAs(
      'pos',
      'pos',
      `SELECT relname FROM pg_class WHERE relnamespace = 'pos'::regnamespace AND relkind IN ('v', 'm')`,
    );
    expect(views).toEqual([]);
  });

  it('primary key ขึ้นต้นด้วยร้าน และ foreign key ระหว่างตารางของร้านจับคู่ร้านเสมอ', async () => {
    const wrong = await queryAs(
      'pos',
      'pos',
      `WITH shop_column AS (
         SELECT attrelid, attnum FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
         WHERE c.relnamespace = 'pos'::regnamespace
           AND a.attname = CASE c.relname WHEN 'shops' THEN 'id' ELSE 'shop_id' END)
       SELECT k.conrelid::regclass::text AS table, k.conname
       FROM pg_constraint k JOIN shop_column s ON s.attrelid = k.conrelid
       LEFT JOIN shop_column t ON t.attrelid = k.confrelid
       WHERE (k.contype = 'p' AND k.conkey[1] <> s.attnum)
          OR (k.contype = 'f' AND t.attnum IS NOT NULL
              AND k.confkey[array_position(k.conkey, s.attnum)] IS DISTINCT FROM t.attnum)`,
    );
    expect(wrong).toEqual([]);
  });
});

describe('สิทธิ์ของ API', () => {
  it('แก้ได้เฉพาะข้อมูลตั้งต้น และลบไม่ได้เลย', async () => {
    const rows = await queryAs<{ name: string; update: boolean; remove: boolean }>(
      'pos',
      'pos',
      `SELECT relname AS name, has_table_privilege('pos_app', oid, 'UPDATE') AS update,
              has_table_privilege('pos_app', oid, 'DELETE, TRUNCATE') AS remove
       FROM pg_class WHERE relnamespace = 'pos'::regnamespace AND relkind = 'r' ORDER BY relname`,
    );
    expect(rows.filter((row) => row.remove)).toEqual([]);
    expect(rows.filter((row) => row.update).map((row) => row.name)).toEqual([
      'branches',
      'categories',
      'devices',
      'dining_tables',
      'modifier_groups',
      'modifiers',
      'product_barcodes',
      'product_modifier_groups',
      'products',
      'registers',
      'shops',
      'staff',
    ]);
  });

  it.each(['subscription_payments', 'entitlements'])('ต่ออายุให้ร้านเองผ่าน %s ไม่ได้', async (table) => {
    const [row] = await queryAs(
      'pos',
      'pos',
      `SELECT has_table_privilege('pos_app', 'pos.${table}', 'INSERT, UPDATE, DELETE') AS writable`,
    );
    expect(row).toEqual({ writable: false });
  });

  it('API อ่านบัญชีและ token ไม่ได้ และบทบาทยืนยันตัวตนอ่านข้อมูลร้านไม่ได้', async () => {
    await expect(queryAs('pos_app', 'pos', 'SELECT 1 FROM auth.accounts')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(queryAs('pos_auth', 'pos', 'SELECT 1 FROM pos.shops')).rejects.toMatchObject({
      code: '42501',
    });
  });

  it.each(['pos', 'pos_owner', 'pos_auth', 'pos_billing'] as const)(
    'รับเฉพาะ pos_app ไม่รับ %s',
    async (role) => {
      await expect(open(role).ping()).rejects.toThrow('pos_app');
    },
  );

  it.each(['pos_owner', 'pos_billing'])('ไม่รับ pos_app ที่เป็นสมาชิกของ %s', async (role) => {
    await queryAs('pos', 'pos', `GRANT ${role} TO pos_app WITH INHERIT FALSE`);
    try {
      await expect(open('pos_app').ping()).rejects.toThrow('pos_app');
    } finally {
      await queryAs('pos', 'pos', `REVOKE ${role} FROM pos_app`);
    }
    await open('pos_app').ping();
  });
});

it('PUBLIC ไม่ได้สิทธิ์ที่ระบบไม่ได้ใช้', async () => {
  const functions = await queryAs<{ name: string }>(
    'pos',
    'pos',
    `SELECT proname AS name FROM pg_proc WHERE pronamespace = 'pos'::regnamespace
       AND has_function_privilege('pos_app', oid, 'EXECUTE')`,
  );
  expect(functions).toEqual([{ name: 'current_shop' }]);
  const [database] = await queryAs(
    'pos',
    'pos',
    `SELECT has_database_privilege('pos_app', current_database(), 'TEMPORARY') AS temporary`,
  );
  expect(database).toEqual({ temporary: false });
});

describe('withShop', () => {
  it('withShopSnapshot เห็นข้อมูล ณ เวลาเดียวกันทุกคำสั่ง และเขียนไม่ได้', async () => {
    const app = open('pos_app');
    const name = 'SELECT name FROM pos.shops';
    const { rows: before } = await app.withShop(cafeId, (tx) => tx.query(name));
    await app.withShopSnapshot(cafeId, async (tx) => {
      expect((await tx.query(name)).rows).toEqual(before);
      await queryAs('pos', 'pos', `UPDATE pos.shops SET name = name || '!' WHERE id = $1`, [
        cafeId,
      ]);
      expect((await tx.query(name)).rows).toEqual(before);
    });
    await queryAs('pos', 'pos', 'UPDATE pos.shops SET name = $2 WHERE id = $1', [
      cafeId,
      before[0]?.name,
    ]);
    await expect(
      app.withShopSnapshot(cafeId, (tx) => tx.query(`UPDATE pos.shops SET name = 'x'`)),
    ).rejects.toThrow('read-only');
  });

  // การเชื่อมต่อเดียวบังคับให้ทุกคำขอใช้ซ้ำกัน ถ้ารหัสร้านค้างจะเห็นทันที
  const pool = new Pool({ connectionString: databaseUrl('pos_app'), max: 1 });
  pool.on('error', () => {});
  afterAll(() => pool.end());
  const shopNames = 'SELECT name FROM pos.shops';

  it('รหัสร้านไม่ค้างหลังจบงาน ทั้งตอนสำเร็จและล้มเหลว', async () => {
    const seen = await withShop(pool, cafeId, (tx) => tx.query(shopNames));
    expect(seen.rows).toEqual([{ name: cafe.name }]);
    expect((await pool.query(shopNames)).rows).toEqual([]);

    await expect(withShop(pool, cafeId, (tx) => tx.query('SELECT 1/0'))).rejects.toThrow();
    expect((await pool.query(shopNames)).rows).toEqual([]);
    const other = await withShop(pool, groceryId, (tx) => tx.query(shopNames));
    expect(other.rows).toEqual([{ name: grocery.name }]);
  });

  it('คำขอของหลายร้านพร้อมกันไม่ปนกัน', async () => {
    const app = open('pos_app');
    const shops = Array.from({ length: 100 }, (_, i) => (i % 2 ? cafe : grocery));
    const names = await Promise.all(
      shops.map((shop) =>
        app.withShop(idOf(shop, 'shop'), async (tx) => {
          await tx.query('SELECT pg_sleep(0.01)');
          return (await tx.query(shopNames)).rows;
        }),
      ),
    );
    expect(names).toEqual(shops.map((shop) => [{ name: shop.name }]));
  });

  it('คำสั่งที่มาหลังจบงานไม่ไปทำงานในร้านของคนถัดไป', async () => {
    const leaked = await withShop(pool, cafeId, async (tx) => tx);
    await expect(leaked.query(shopNames)).rejects.toThrow('จบไปแล้ว');
  });

  it('ไม่บอกว่าสำเร็จ ถ้าโค้ดกลืนข้อผิดพลาดจนฐานข้อมูลยกเลิกงาน', async () => {
    const work = withShop(pool, cafeId, async (tx) => {
      await tx.query('SELECT 1/0').catch(() => {});
    });
    await expect(work).rejects.toThrow('ถูกยกเลิก');
  });

  it('ไม่ให้คุม transaction เอง แต่ใช้ SAVEPOINT ได้', async () => {
    for (const sql of ['COMMIT', ' rollback;', 'BEGIN']) {
      await expect(
        withShop(pool, cafeId, (tx) => tx.query(sql)),
        sql,
      ).rejects.toThrow('ห้ามคุม');
    }
    const rows = await withShop(pool, cafeId, async (tx) => {
      await tx.query('SAVEPOINT attempt');
      await tx.query('SELECT 1/0').catch(() => {});
      await tx.query('ROLLBACK TO attempt');
      return (await tx.query(shopNames)).rows;
    });
    expect(rows).toEqual([{ name: cafe.name }]);
  });

  it('ไม่รับรหัสร้านที่ไม่ใช่ UUID', async () => {
    await expect(withShop(pool, "' OR true", async () => {})).rejects.toThrow('UUID');
  });
});

describe('กฎของบิล', () => {
  const app = () => open('pos_app');
  const save = (shop: typeof cafe, bill: Omit<Bill, 'id'>, overrides = {}) => {
    const id = randomUUID();
    return app()
      .withShop(idOf(shop, 'shop'), (tx) => insertBill(tx, shop, { id, ...bill }, overrides))
      .then((total) => ({ id, total }));
  };
  const vat = (vatable: number, exempt: number, amount: number) => ({
    rateBp: 700,
    vatable,
    exempt,
    amount,
  });
  const examples: [string, typeof cafe, number, Omit<Bill, 'id'>][] = [
    ['ไม่จด VAT', grocery, 12_000, { lines: [{ unit: 5000, modifiers: 1000, qty: 2 }] }],
    ['สินค้า 107', cafe, 10_700, { lines: [{ unit: 10_700 }], vat: vat(10_700, 0, 700) }],
    [
      'มีสินค้ายกเว้นและส่วนลด',
      cafe,
      14_000,
      {
        lines: [
          { unit: 10_000, billDiscount: 667 },
          { unit: 5000, billDiscount: 333, exempt: true },
        ],
        vat: vat(9333, 4667, 611),
      },
    ],
    [
      'ค่าบริการ 10%',
      cafe,
      42_350,
      {
        lines: [
          { unit: 25_000, serviceCharge: 2500 },
          { unit: 4500, qty: 3, serviceCharge: 1350 },
        ],
        serviceChargeBp: 1000,
        vat: vat(42_350, 0, 2771),
      },
    ],
    [
      'ลดท้ายบิลไม่ลงตัว',
      cafe,
      8900,
      { lines: [{ unit: 3300, qty: 3, billDiscount: 1000 }], vat: vat(8900, 0, 582) },
    ],
  ];

  it.each(examples)('รับตัวอย่างใน spec: %s', async (_name, shop, expected, bill) => {
    expect((await save(shop, bill)).total).toBe(expected);
  });

  it('ไม่รับ VAT ที่ผิดไปหนึ่งสตางค์', async () => {
    const bill = { lines: [{ unit: 10_700 }], vat: vat(10_700, 0, 701) };
    await expect(save(cafe, bill)).rejects.toThrow('order_vat');
  });

  it.each([
    ['ยอดรายการไม่ตรงหัวบิล', { items_satang: 6000, total_satang: 6000 }],
    ['จำนวนรายการไม่ตรงหัวบิล', { line_count: 2 }],
  ])('ไม่รับบิลที่%s', async (_name, overrides) => {
    await expect(save(grocery, { lines: [{ unit: 5000 }] }, overrides)).rejects.toThrow(
      'does not balance',
    );
  });

  it('เพิ่มรายการเข้าบิลที่ปิดแล้วไม่ได้ แม้ราคา 0 บาท', async () => {
    const { id } = await save(grocery, { lines: [{ unit: 5000 }] });
    const add = app().withShop(groceryId, (tx) => insertBillLine(tx, grocery, id, 2, { unit: 0 }));
    await expect(add).rejects.toThrow('does not balance');
  });

  it('ไม่รับบิลถ้ารหัสร้านถูกเปลี่ยนก่อนจบงาน เพราะตรวจยอดไม่ได้', async () => {
    const work = app().withShop(groceryId, async (tx) => {
      await insertBill(tx, grocery, { id: randomUUID(), lines: [{ unit: 5000 }] });
      await tx.query(`SELECT set_config('app.shop_id', '', true)`);
    });
    await expect(work).rejects.toThrow('does not balance');
  });

  it('คืนเงินพร้อมกันเกินบิลไม่ได้ และเพิ่มรายการเข้าใบคืนเงินเดิมไม่ได้', async () => {
    const { id: orderId } = await save(grocery, { lines: [{ unit: 5000 }, { unit: 0 }] });
    const refunds = [randomUUID(), randomUUID()].map((id) => ({
      id,
      orderId,
      qty: 1,
      amount: 5000,
    }));
    const results = await Promise.allSettled(
      refunds.map((refund) => app().withShop(groceryId, (tx) => insertRefund(tx, grocery, refund))),
    );
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { message: expect.stringContaining('exceeds order') },
    });

    const saved = refunds[results.findIndex((result) => result.status === 'fulfilled')];
    if (!saved) throw new Error('ไม่มีใบคืนเงินที่สำเร็จ');
    const add = app().withShop(groceryId, (tx) =>
      insertRefundLine(tx, grocery, { ...saved, amount: 0 }, 2),
    );
    await expect(add).rejects.toThrow('does not balance');
  });

  describe('ใบคืนเงิน', () => {
    const refund = (shop: typeof cafe, orderId: string, amount: number, overrides = {}, qty = 1) =>
      app().withShop(idOf(shop, 'shop'), (tx) =>
        insertRefund(tx, shop, { id: randomUUID(), orderId, qty, amount }, overrides),
      );
    const tax = (vatable: number, exempt: number, amount: number) => ({
      vatable_gross_satang: vatable,
      exempt_satang: exempt,
      vat_satang: amount,
    });

    it('ทยอยคืนจนหมดได้ และ VAT รวมเท่าบิลเดิมแม้มีเศษสตางค์', async () => {
      const { id } = await save(cafe, { lines: [{ unit: 100, qty: 3 }], vat: vat(300, 0, 20) });
      for (const amount of [7, 6, 7]) await refund(cafe, id, 100, tax(100, 0, amount));
    });

    it.each([
      ['VAT มากไป', tax(10_700, 0, 1400), 'wrong vat'],
      ['VAT ติดลบ', tax(10_700, 0, -5000), 'vat_satang_check'],
      ['ระบุสินค้ามี VAT เป็นยกเว้น', tax(0, 10_700, 0), 'does not balance'],
      ['ยอดยกเว้นติดลบ', tax(99_999, -89_299, 700), 'exempt_satang_check'],
    ])('ไม่รับ%s', async (_name, overrides, reason) => {
      const { id } = await save(cafe, {
        lines: [{ unit: 10_700, qty: 2 }],
        vat: vat(21_400, 0, 1400),
      });
      await expect(refund(cafe, id, 10_700, overrides)).rejects.toThrow(reason);
    });

    it('บิลไม่จด VAT ต้องไม่มียอดภาษีในใบคืน', async () => {
      const { id } = await save(grocery, { lines: [{ unit: 5000 }] });
      await expect(refund(grocery, id, 5000, tax(5000, 0, 0))).rejects.toThrow('does not balance');
    });

    it('ยกเลิกบิลต้องครบทั้งบิลและทำได้ครั้งเดียว', async () => {
      const kind = { kind: 'void' };
      const { id } = await save(grocery, { lines: [{ unit: 5000, qty: 2 }] });
      await expect(refund(grocery, id, 5000, kind)).rejects.toThrow('does not cover');
      await refund(grocery, id, 10_000, kind, 2);
      await expect(refund(grocery, id, 10_000, kind, 2)).rejects.toThrow('exceeds order');

      const partly = await save(grocery, { lines: [{ unit: 5000, qty: 2 }] });
      await refund(grocery, partly.id, 5000);
      await expect(refund(grocery, partly.id, 5000, kind)).rejects.toThrow('does not cover');
    });
  });

  describe('เอกสาร', () => {
    let docNo = 100;
    const issue = (orderId: string, row: Record<string, unknown>) => {
      docNo += 1;
      return app().withShop(cafeId, (tx) =>
        insert(tx, 'pos.documents', {
          shop_id: cafeId,
          id: randomUUID(),
          order_id: orderId,
          series_id: idOf(cafe, 'series'),
          doc_no: docNo,
          doc_type: 'tax_abbreviated',
          tax_profile_id: idOf(cafe, 'taxProfile'),
          rd_machine_code: 'TEST-0000',
          issued_at: new Date(),
          business_date: '2026-12-24',
          ...row,
        }),
      );
    };
    const newBill = () => save(cafe, { lines: [{ unit: 10_700 }], vat: vat(10_700, 0, 700) });

    it('บิลหนึ่งใบออกใบอย่างย่อได้ใบเดียว', async () => {
      const { id } = await newBill();
      await issue(id, {});
      await expect(issue(id, {})).rejects.toThrow('documents_one_per_sale');
    });

    it('ใช้ชุดเลขของเอกสารชนิดอื่นไม่ได้', async () => {
      const { id } = await newBill();
      const full = { doc_type: 'tax_full', buyer: {} };
      await expect(issue(id, full)).rejects.toThrow('series_id');
    });

    it('อ้างใบคืนเงินหรือใบเดิมของบิลอื่นไม่ได้', async () => {
      const { id } = await newBill();
      const slip = {
        doc_type: 'refund_slip',
        series_id: idOf(cafe, 'refundSeries'),
        refund_id: idOf(cafe, 'refund'),
      };
      await expect(issue(id, slip)).rejects.toThrow('refund_id');

      const fullSeries = randomUUID();
      await app().withShop(cafeId, (tx) =>
        insert(tx, 'pos.doc_series', {
          shop_id: cafeId,
          id: fullSeries,
          register_id: idOf(cafe, 'register'),
          device_id: idOf(cafe, 'device'),
          doc_type: 'tax_full',
          prefix: 'F01A',
        }),
      );
      const full = {
        doc_type: 'tax_full',
        series_id: fullSeries,
        buyer: {},
        replaces_id: idOf(cafe, 'document'),
      };
      await expect(issue(id, full)).rejects.toThrow('replaces_id');
      await issue(idOf(cafe, 'order'), full);
    });
  });

  it('แก้ข้อมูลผู้เสียภาษีในวันเดียวกันได้ด้วยการเพิ่มแถว', async () => {
    const add = app().withShop(groceryId, (tx) =>
      tx.query(
        `INSERT INTO pos.shop_tax_profiles (shop_id, id, effective_from, vat_registered)
         VALUES ($1, $2, '2026-01-01', false)`,
        [groceryId, randomUUID()],
      ),
    );
    await expect(add).resolves.toMatchObject({ rowCount: 1 });
  });
});
