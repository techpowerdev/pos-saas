import { fileURLToPath } from 'node:url';
import { fromJsonNames, legalStatusSchema, operatorLegalSchema, shopLegalSchema } from '@pos/core';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  createAuthDatabase,
  createBillingDatabase,
  createDatabase,
  migrate,
} from '../../apps/api/src/platform/index.ts';
import { appOrigin, Client, createHelpers, newPhone, newShop, startApp } from './account-client.ts';
import { databaseUrl, queryAs } from './database.ts';

// ใช้ฐานข้อมูลแยก เพราะหลังประกาศแล้วทุกการสมัครต้องยอมรับ
const database = 'legal_probe';
const realOrigin = 'https://pos.example';
const texts = {
  terms: '# ข้อตกลงสมมติ\n\n<script>alert(1)</script>',
  dataProcessing: 'การประมวลผลสมมติ',
  privacy: 'นโยบายสมมติ',
};
type Server = ReturnType<typeof startApp>;
let server: Server;
/** แอปเดียวกันบนโดเมนจริงสมมติ */
let live: Server;
let operator: Client;

const admin = <Row extends object>(sql: string, values: unknown[] = []) =>
  queryAs<Row & Record<string, unknown>>('pos', database, sql, values);
const probe = (overrides: Parameters<typeof startApp>[0] = {}) => {
  const databases = {
    database: createDatabase(databaseUrl('pos_app', database), () => {}),
    auth: createAuthDatabase(databaseUrl('pos_auth', database), () => {}),
    billing: createBillingDatabase(databaseUrl('pos_billing', database), () => {}),
  };
  const started = startApp({ ...databases, ...overrides });
  const close = async () => {
    await started.close();
    await Promise.all(Object.values(databases).map((item) => item.close()));
  };
  return { ...started, ...databases, close };
};
const day = (offset: number) =>
  new Date(Date.now() + 7 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);

async function signUp({ app, sms }: Server = server, origin = appOrigin, phone = newPhone()) {
  const client = new Client(app, origin);
  await createHelpers({ app, sms }).signIn(client, phone);
  return { client, phone };
}
const publish = (lastEdition: number, change: object = {}, client = operator) =>
  client.post('/v1/operator/legal-editions', {
    lastEdition,
    effectiveOn: day(0),
    ...texts,
    ...change,
  });
const evidence = (shopId: string) =>
  admin(
    `SELECT a.edition, a.phone_e164, a.owner_name, a.account_id = m.account_id AS same_account,
       a.accepted_at > now() - interval '1 minute' AS fresh, a.texts_hash = e.texts_hash AS same_text
     FROM auth.legal_acceptances a JOIN auth.legal_editions e USING (edition)
     JOIN auth.memberships m USING (shop_id) WHERE a.shop_id = $1`,
    [shopId],
  );

beforeAll(async () => {
  await queryAs('pos', 'postgres', `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  await queryAs('pos', 'postgres', `CREATE DATABASE ${database} OWNER pos_owner`);
  await migrate(
    databaseUrl('pos_owner', database),
    fileURLToPath(new URL('../../apps/api/migrations', import.meta.url)),
  );
  server = probe();
  live = probe({ appOrigin: realOrigin });
  const signedIn = await signUp();
  server.operatorPhones.push(`+66${signedIn.phone.slice(1)}`);
  operator = signedIn.client;
});
afterAll(async () => {
  await Promise.all([server?.close(), live?.close()]);
});
beforeEach(() => admin('TRUNCATE auth.legal_acceptances, auth.legal_editions'));

it('ยังไม่ประกาศ: เครื่องพัฒนาสมัครได้ โดเมนจริงปิดรับสมัครแต่ร้านเดิมเข้าใช้ได้', async () => {
  const { client, phone } = await signUp();
  const status = legalStatusSchema.parse((await client.get('/v1/legal')).body);
  expect(status).toEqual({ current: null, signupOpen: true });
  expect((await client.post('/v1/shops', newShop)).status).toBe(201);
  expect(shopLegalSchema.parse((await client.get('/v1/shop/legal')).body).accepted).toBeNull();

  const stranger = await signUp(live, realOrigin);
  expect((await stranger.client.get('/v1/legal')).body.signupOpen).toBe(false);
  const refused = await stranger.client.post('/v1/shops', newShop);
  expect(refused.body).toMatchObject({ code: 'signup_closed', message: expect.any(String) });
  expect((await stranger.client.get('/v1/me')).body.owner.shop).toBeNull();
  // เบอร์เดิมขอรหัสซ้ำได้หลังพักหนึ่งนาที
  await admin('DELETE FROM auth.rate_limits');
  const existing = await signUp(live, realOrigin, phone);
  expect((await existing.client.get('/v1/staff')).status).toBe(200);
});

it('ต้องยอมรับฉบับปัจจุบัน และหลักฐานไม่เปลี่ยนตามเบอร์หรือชื่อใหม่', async () => {
  expect((await publish(0)).status).toBe(200);
  const { client, phone } = await signUp(live, realOrigin);
  const { current, signupOpen } = legalStatusSchema.parse((await client.get('/v1/legal')).body);
  expect(signupOpen).toBe(true);
  expect(current).toEqual({ edition: 1, effectiveOn: day(0), ...texts });

  for (const legalEdition of [undefined, 2]) {
    const refused = await client.post('/v1/shops', { ...newShop, legalEdition });
    expect(refused.body.code).toBe('legal_changed');
  }
  expect((await client.post('/v1/shops', { ...newShop, legalEdition: 0 })).status).toBe(400);
  expect((await client.get('/v1/me')).body.owner.shop).toBeNull();

  const { status, body } = await client.post('/v1/shops', { ...newShop, legalEdition: 1 });
  expect(status).toBe(201);
  const recorded = {
    edition: 1,
    phone_e164: `+66${phone.slice(1)}`,
    owner_name: newShop.ownerName,
    same_account: true,
    fresh: true,
    same_text: true,
  };
  expect(await evidence(body.id)).toEqual([recorded]);
  await admin(`UPDATE auth.accounts SET phone_e164 = $1 WHERE phone_e164 = $2`, [
    `+66${newPhone().slice(1)}`,
    recorded.phone_e164,
  ]);
  await admin(`UPDATE pos.staff SET name = 'ชื่อใหม่' WHERE shop_id = $1`, [body.id]);
  expect(await evidence(body.id)).toEqual([recorded]);

  // ประกาศฉบับใหม่แล้ว ร้านยังเห็นฉบับที่ตัวเองยอมรับ
  expect((await publish(1, { terms: 'ข้อตกลงใหม่' })).status).toBe(200);
  const { accepted } = shopLegalSchema.parse((await client.get('/v1/shop/legal')).body);
  expect(accepted).toMatchObject({ edition: 1, ...texts });
});

it('ร้านหนึ่งไม่เห็นหลักฐานของอีกร้าน', async () => {
  const other = await signUp();
  await other.client.post('/v1/shops', newShop);
  await publish(0);
  const { client } = await signUp();
  const { body } = await client.post('/v1/shops', { ...newShop, legalEdition: 1 });
  const reply = await other.client.get(`/v1/shop/legal?shop_id=${body.id}`);
  expect(reply.body).toEqual({ accepted: null });
});

it('กดพร้อมกันได้หลักฐานเดียว', async () => {
  await publish(0);
  const { client } = await signUp();
  const shop = { ...newShop, legalEdition: 1 };
  const replies = await Promise.all(
    Array.from({ length: 5 }, () => client.copy().post('/v1/shops', shop)),
  );
  const created = replies.filter(({ status }) => status === 201);
  expect(created).toHaveLength(1);
  expect(await evidence(created[0]?.body.id)).toHaveLength(1);
});

it('ล่มตอนบันทึกหลักฐาน ยังเข้าร้านไม่ได้ และทำต่อต้องยอมรับฉบับที่ใช้อยู่ตอนนั้น', async () => {
  await publish(0);
  let failures = 0;
  const flaky = probe({
    auth: {
      ...server.auth,
      withAuth: (work) =>
        server.auth.withAuth((tx) =>
          work({
            query: ((sql: string, ...rest: unknown[]) =>
              sql.includes('INTO auth.legal_acceptances') && failures++ === 0
                ? Promise.reject(new Error('ล่ม'))
                : Reflect.apply(tx.query, tx, [sql, ...rest])) as typeof tx.query,
          }),
        ),
    },
  });
  try {
    const { client } = await signUp(flaky);
    const shop = { ...newShop, legalEdition: 1 };
    expect((await client.post('/v1/shops', shop)).status).toBe(500);
    expect((await client.get('/v1/me')).body.owner.shop).toBeNull();
    await publish(1, { privacy: 'นโยบายใหม่' });
    expect((await client.post('/v1/shops', shop)).body.code).toBe('legal_changed');
    const { status, body } = await client.post('/v1/shops', { ...shop, legalEdition: 2 });
    expect(status).toBe(201);
    expect(await evidence(body.id)).toMatchObject([{ edition: 2, same_text: true }]);
  } finally {
    await flaky.close();
  }
});

it('ฉบับที่ตั้งวันล่วงหน้าเริ่มใช้เองตามวันในเวลาไทย', async () => {
  await publish(0);
  const { body } = await publish(1, { effectiveOn: day(1), terms: 'ข้อตกลงใหม่' });
  const { editions, latest, today } = operatorLegalSchema.parse(body);
  expect(today).toBe(day(0));
  expect(editions.map(({ edition, status }) => [edition, status])).toEqual([
    [2, 'scheduled'],
    [1, 'current'],
  ]);
  expect(latest).toMatchObject({ edition: 2, terms: 'ข้อตกลงใหม่' });
  const current = async () => (await operator.get('/v1/legal')).body.current.edition;
  expect(await current()).toBe(1);
  // เลื่อนวันแทนการรอ
  await admin('UPDATE auth.legal_editions SET effective_on = effective_on - 1');
  expect(await current()).toBe(2);
  const { editions: later } = (await operator.get('/v1/operator/legal-editions')).body;
  expect(later.map(({ status }: { status: string }) => status)).toEqual(['current', 'replaced']);
});

it('ประกาศข้อความหรือวันที่ผิดไม่ได้', async () => {
  for (const change of [
    { terms: ' ' },
    { privacy: 'ติดต่อ 【อีเมล】' },
    { dataProcessing: 'ฉบับร่าง' },
    { effectiveOn: day(-1) },
    { effectiveOn: day(366) },
    { effectiveOn: '2570-01-01' },
    { terms: 'ก\ud800' },
  ]) {
    const { status, body } = await publish(0, change);
    expect(status).toBe(400);
    expect(body.message).toMatch(/[ก-๙]/);
  }
  expect(await admin('SELECT edition FROM auth.legal_editions')).toHaveLength(0);
});

it('ฉบับที่ตั้งวันผิดถูกแทนด้วยฉบับใหม่ที่เริ่มก่อนได้', async () => {
  await publish(0, { effectiveOn: day(300) });
  const { client } = await signUp(live, realOrigin);
  expect((await client.get('/v1/legal')).body.signupOpen).toBe(false);
  await publish(1, { effectiveOn: day(5) });
  const { body } = await publish(2, { terms: 'ฉบับที่ถูก' });
  const statuses = operatorLegalSchema.parse(body).editions.map(({ status }) => status);
  // ฉบับที่ 1 และ 2 ไม่มีวันได้ใช้ แม้ถึงวันของมัน
  expect(statuses).toEqual(['current', 'replaced', 'replaced']);
  expect((await client.get('/v1/legal')).body).toMatchObject({
    current: { edition: 3, terms: 'ฉบับที่ถูก' },
    signupOpen: true,
  });
  await admin('UPDATE auth.legal_editions SET effective_on = effective_on - 300');
  expect((await client.get('/v1/legal')).body.current.edition).toBe(3);
});

it('ส่งซ้ำหรือประกาศพร้อมกันได้ฉบับเดียว', async () => {
  expect((await publish(0)).status).toBe(200);
  const again = await publish(0);
  expect(again.status).toBe(200);
  expect(again.body.editions).toHaveLength(1);
  const replies = await Promise.all(
    ['ก', 'ข', 'ค'].map((terms) => publish(1, { terms }, operator.copy())),
  );
  expect(replies.map(({ body }) => body.code ?? 'ok').sort()).toEqual([
    'legal_outdated',
    'legal_outdated',
    'ok',
  ]);
});

it('เฉพาะทีมงานประกาศได้', async () => {
  const { client } = await signUp();
  expect((await publish(0, {}, client)).body.code).toBe('operator_required');
  expect((await publish(0, {}, new Client(server.app))).body.code).toBe('owner_required');
  expect((await client.get('/v1/legal')).body.current).toBeNull();
});

it('ฐานข้อมูลไม่ให้ API แก้หรือลบฉบับและหลักฐาน และบทบาทอื่นอ่านไม่ได้', async () => {
  await publish(0);
  const { client } = await signUp();
  await client.post('/v1/shops', { ...newShop, legalEdition: 1 });
  for (const table of ['auth.legal_editions', 'auth.legal_acceptances']) {
    for (const sql of [
      `DELETE FROM ${table}`,
      `UPDATE ${table} SET edition = 9`,
      `TRUNCATE ${table}`,
    ]) {
      await expect(queryAs('pos_auth', database, sql)).rejects.toThrow('permission denied');
    }
    for (const role of ['pos_app', 'pos_billing'] as const) {
      await expect(queryAs(role, database, `SELECT * FROM ${table}`)).rejects.toThrow(
        'permission denied',
      );
    }
  }
});

it('ลายนิ้วมือตรวจซ้ำได้จากข้อความ', async () => {
  await publish(0);
  const bytes = new TextEncoder().encode(
    JSON.stringify([texts.terms, texts.dataProcessing, texts.privacy]),
  );
  const expected = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
  const rows = await admin(`SELECT encode(texts_hash, 'hex') AS hash FROM auth.legal_editions`);
  expect(rows).toEqual([{ hash: expected }]);
  const raw = await server.app.inject('/v1/legal');
  expect(fromJsonNames(raw.json())).toMatchObject({ current: { edition: 1 } });
});
