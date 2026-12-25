import { randomUUID } from 'node:crypto';
import {
  type AuditLog,
  auditPageSchema,
  deviceProfileSchema,
  readPromptpay,
  staffListSchema,
} from '@pos/core';
import { afterAll, describe, expect, it } from 'vitest';
import { audit } from '../../apps/api/src/account/index.ts';
import { type Client, createHelpers, ownerPin, startApp } from './account-client.ts';
import { queryAs } from './database.ts';

const server = startApp();
const { database } = server;
const { openShop, enroll } = createHelpers(server);
afterAll(server.close);

const sql = <Row extends object>(text: string, values: unknown[] = []) =>
  queryAs<Row & Record<string, unknown>>('pos', 'pos', text, values);
const logs = async (client: Client, query: string) =>
  auditPageSchema.parse((await client.get(`/v1/audit-logs?${query}`)).body);
const actions = async (client: Client, query: string) =>
  (await logs(client, query)).entries.map((entry) => entry.action);
/** ใส่ประวัติเองเพื่อกำหนดเวลาได้ */
const add = (shopId: string, action: string, occurredAt: string, staffId: string | null = null) =>
  database.withShop(shopId, (tx) =>
    audit(tx, { shopId, staffId, action, entity: 'test', entityId: randomUUID(), occurredAt }),
  );

describe('เพดานส่วนลดของคนขาย', () => {
  it('เริ่มที่ 10% เจ้าของเปลี่ยนได้ เครื่องได้ค่าใหม่ และมีประวัติ', async () => {
    const { owner, registerId, shopId, ownerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    const capOnDevice = async () =>
      deviceProfileSchema.parse((await device.get('/v1/device')).body).shop.discountCapBp;
    expect((await owner.get('/v1/shop/settings')).body).toMatchObject({ discountCapBp: 1000 });
    expect(await capOnDevice()).toBe(1000);

    const { body } = await owner.patch('/v1/shop/settings', { discountCapBp: 0 });
    expect(body).toMatchObject({ discountCapBp: 0 });
    expect((await owner.get('/v1/shop/settings')).body).toMatchObject({ discountCapBp: 0 });
    expect(await capOnDevice()).toBe(0);
    // ค่าเดิมซ้ำไม่ใช่การเปลี่ยน
    await owner.patch('/v1/shop/settings', { discountCapBp: 0 });

    const rows = await sql(
      `SELECT actor_staff_id, before, after FROM pos.audit_logs
       WHERE shop_id = $1 AND action = 'shop.update_settings'`,
      [shopId],
    );
    expect(rows).toEqual([
      {
        actor_staff_id: ownerId,
        before: { discount_cap_bp: 1000 },
        after: { discount_cap_bp: 0 },
      },
    ]);
  });

  it('ไม่ทับค่าตั้งอื่นของร้าน', async () => {
    const { owner, shopId } = await openShop();
    await sql(`UPDATE pos.shops SET settings = '{"receipt_footer":"ขอบคุณ"}' WHERE id = $1`, [
      shopId,
    ]);
    await owner.patch('/v1/shop/settings', { discountCapBp: 2000 });
    const rows = await sql('SELECT settings FROM pos.shops WHERE id = $1', [shopId]);
    expect(rows).toEqual([{ settings: { receipt_footer: 'ขอบคุณ', discount_cap_bp: 2000 } }]);
  });

  it('ค่าในฐานข้อมูลที่ใช้ไม่ได้ เครื่องยังทำงานด้วย 10% และเจ้าของแก้กลับได้', async () => {
    const { owner, registerId, shopId } = await openShop();
    const { device } = await enroll(owner, registerId);
    for (const broken of ['null', '20000']) {
      await sql('UPDATE pos.shops SET settings = $2::jsonb WHERE id = $1', [
        shopId,
        `{"discount_cap_bp":${broken}}`,
      ]);
      expect((await device.get('/v1/device')).body.shop.discountCapBp).toBe(1000);
      expect((await owner.get('/v1/shop/settings')).body).toMatchObject({ discountCapBp: 1000 });
      const changed = await owner.patch('/v1/shop/settings', { discountCapBp: 500 });
      expect(changed.body).toMatchObject({ discountCapBp: 500 });
    }
  });

  it('ไม่รับค่านอกตัวเลือก และคนขายที่ใช้เครื่องแก้ไม่ได้', async () => {
    const { owner, registerId } = await openShop();
    for (const change of [{ discountCapBp: 1500 }, { discountCapBp: '1000' }, {}]) {
      expect((await owner.patch('/v1/shop/settings', change)).status).toBe(400);
    }
    const { device } = await enroll(owner, registerId);
    const refused = await device.patch('/v1/shop/settings', { discountCapBp: 2000 });
    expect(refused.body.code).toBe('owner_required');
    expect((await owner.get('/v1/shop/settings')).body).toMatchObject({ discountCapBp: 1000 });
  });
});

describe('พร้อมเพย์ของร้าน', () => {
  const url = '/v1/shop/promptpay';
  const promptpay = { id: '0812345678', accountName: 'ร้านสมมติ' };

  it('ตั้ง เปลี่ยน และเลิกใช้ เครื่องได้ค่าใหม่ และประวัติมีแค่เลข 4 ตัวท้าย', async () => {
    const { owner, registerId, shopId, ownerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    await owner.patch('/v1/shop/settings', { discountCapBp: 500 });
    let from = 0;
    /** สิ่งที่เครื่องได้จากการดึงครั้งถัดไป `undefined` คือไม่มีอะไรเปลี่ยน */
    const onDevice = async () => {
      const { body } = await device.get(`/v1/sync/pull?from=${from}`);
      from = body.to;
      return body.shops[0] && readPromptpay(body.shops[0].settings);
    };
    expect((await owner.get(url)).body).toEqual({ promptpay: null });
    expect(await onDevice()).toBeNull();

    const typed = { ...promptpay, id: '081-234-5678' };
    expect((await owner.put(url, { promptpay: typed })).body).toEqual({ promptpay });
    expect((await owner.get(url)).body).toEqual({ promptpay });
    expect(await onDevice()).toEqual(promptpay);
    // ค่าเดิมซ้ำไม่ใช่การเปลี่ยน
    await owner.put(url, { promptpay });
    expect(await onDevice()).toBeUndefined();

    const next = { id: '0000000000001', accountName: 'บัญชีใหม่' };
    await owner.put(url, { promptpay: next });
    expect(await onDevice()).toEqual(next);
    expect((await owner.put(url, { promptpay: null })).body).toEqual({ promptpay: null });
    expect(await onDevice()).toBeNull();
    expect((await owner.get('/v1/shop/settings')).body).toMatchObject({ discountCapBp: 500 });

    const rows = await sql(
      `SELECT actor_staff_id, before, after FROM pos.audit_logs
       WHERE shop_id = $1 AND action = 'shop.update_promptpay' ORDER BY occurred_at`,
      [shopId],
    );
    expect(rows).toEqual(
      [
        [null, '5678'],
        ['5678', '0001'],
        ['0001', null],
      ].map(([before, after]) => ({
        actor_staff_id: ownerId,
        before: { id_end: before },
        after: { id_end: after },
      })),
    );
  });

  it('เจ้าของที่เข้าด้วย PIN คนขาย และเครื่องแก้ไม่ได้ และไม่รับเลขผิด', async () => {
    const { owner, registerId, ownerId } = await openShop();
    await owner.put(url, { promptpay });
    const { device } = await enroll(owner, registerId);
    const thief = { promptpay: { ...promptpay, id: '0898765432' } };
    expect((await device.put(url, thief)).body.code).toBe('owner_required');
    expect((await device.get(url)).body.code).toBe('owner_required');
    await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
    expect((await device.put(url, thief)).body.code).toBe('otp_required');
    expect((await device.put(url, { promptpay: null })).body.code).toBe('otp_required');
    expect((await device.get(url)).body).toEqual({ promptpay });

    const wrong = [{}, { promptpay: 'x' }, { promptpay: { id: promptpay.id } }];
    for (const body of [...wrong, { promptpay: { ...promptpay, id: '0000000000002' } }]) {
      expect((await owner.put(url, body)).status).toBe(400);
    }
    expect((await owner.get(url)).body).toEqual({ promptpay });
  });
});

describe('ประวัติ', () => {
  it('บอกคนทำ ผู้อนุมัติ เวลาที่เกิด และเวลาที่ได้รับ แม้คนนั้นเลิกใช้แล้ว', async () => {
    const { owner, shopId, ownerId } = await openShop();
    const { body: cashier } = await owner.post('/v1/staff', { name: 'ฝน', pin: '4829' });
    await database.withShop(shopId, (tx) =>
      audit(tx, {
        shopId,
        staffId: cashier.id,
        approvedBy: ownerId,
        action: 'order.discount',
        entity: 'order',
        entityId: randomUUID(),
        after: { discount_satang: 2400 },
        occurredAt: '2026-03-10T09:00:00.000Z',
      }),
    );
    await owner.patch(`/v1/staff/${cashier.id}`, { archived: true });
    const names = async (url: string) =>
      staffListSchema
        .parse((await owner.get(url)).body)
        .staff.map(({ name, archived }) => [name, archived]);
    expect(await names('/v1/staff')).toEqual([['เจ้าของสมมติ', false]]);
    expect(await names('/v1/staff?include_archived=true')).toEqual([
      ['เจ้าของสมมติ', false],
      ['ฝน', true],
    ]);
    expect(await actions(owner, `from=2026-03-10&to=2026-03-10&staff_id=${cashier.id}`)).toEqual([
      'order.discount',
    ]);

    const { entries } = await logs(owner, 'from=2026-03-10&to=2026-03-10');
    expect(entries).toMatchObject([
      {
        action: 'order.discount',
        actor: { id: cashier.id, name: 'ฝน' },
        approver: { id: ownerId, name: 'เจ้าของสมมติ' },
        after: { discountSatang: 2400 },
        occurredAt: '2026-03-10T09:00:00.000Z',
      },
    ]);
    const received = Date.parse(entries[0]?.receivedAt ?? '');
    expect(Math.abs(Date.now() - received)).toBeLessThan(5 * 60_000);
  });

  it('วันที่เป็นไปตามเวลาของร้าน รวมวินาทีแรกและวินาทีสุดท้ายของวัน', async () => {
    const { owner, shopId } = await openShop();
    await add(shopId, 'a.before', '2026-03-09T16:59:59.999Z');
    await add(shopId, 'a.first', '2026-03-09T17:00:00.000Z');
    await add(shopId, 'a.last', '2026-03-10T16:59:59.999Z');
    await add(shopId, 'a.after', '2026-03-10T17:00:00.000Z');
    expect(await actions(owner, 'from=2026-03-10&to=2026-03-10')).toEqual(['a.last', 'a.first']);
  });

  it('เครื่องที่นาฬิกาเดินเร็วไม่ทำให้รายการหายจากช่วงที่ดูถึงล่าสุด', async () => {
    const { owner, shopId } = await openShop();
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString();
    await add(shopId, 'a.future', tomorrow);
    const from = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    expect(await actions(owner, `from=${from}`)).toEqual(['a.future', 'shop.create']);
  });

  it('กรองตามคนได้ทั้งคนทำและผู้อนุมัติ และกรองตามเรื่อง', async () => {
    const { owner, shopId, ownerId } = await openShop();
    const { body: cashier } = await owner.post('/v1/staff', { name: 'ฝน', pin: '4829' });
    const at = '2026-03-10T09:00:00.000Z';
    await add(shopId, 'held_bill.discard', at, cashier.id);
    await add(shopId, 'staff.update', at, ownerId);
    await add(shopId, 'shop.update_settings', at, ownerId);
    await add(shopId, 'product.update', at, ownerId);
    // ชื่อที่ขึ้นต้นคล้ายกันต้องไม่ติดมา
    await add(shopId, 'staffing.update', at, ownerId);
    await database.withShop(shopId, (tx) =>
      audit(tx, {
        shopId,
        staffId: cashier.id,
        approvedBy: ownerId,
        action: 'order.discount',
        entity: 'order',
        entityId: randomUUID(),
        occurredAt: at,
      }),
    );
    const day = 'from=2026-03-10&to=2026-03-10';
    const sorted = async (query: string) => (await actions(owner, `${day}&${query}`)).sort();
    expect(await sorted(`staff_id=${cashier.id}`)).toEqual(['held_bill.discard', 'order.discount']);
    expect(await sorted(`staff_id=${ownerId}`)).toHaveLength(5);
    expect(await sorted('topic=money')).toEqual(['held_bill.discard', 'order.discount']);
    expect(await sorted('topic=people')).toEqual(['staff.update']);
    expect(await sorted('topic=catalog')).toEqual(['product.update']);
    expect(await sorted('topic=shop')).toEqual(['shop.update_settings']);
    expect(await sorted(`topic=money&staff_id=${ownerId}`)).toEqual(['order.discount']);
  });

  it('ดูต่อได้ครบ ไม่ซ้ำและไม่ตกหล่น แม้หลายรายการเกิดเวลาเดียวกันหรือต่างกันไมโครวินาที', async () => {
    const { owner, shopId } = await openShop();
    await sql(
      `INSERT INTO pos.audit_logs (shop_id, id, action, entity, occurred_at)
       SELECT $1, gen_random_uuid(), 'a.' || n, 'test',
              '2026-03-10T09:00:00Z'::timestamptz + (n / 40) * interval '1 microsecond'
       FROM generate_series(1, 125) AS n`,
      [shopId],
    );
    const seen: AuditLog[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    do {
      const page = await logs(
        owner,
        `from=2026-03-10&to=2026-03-10${cursor ? `&cursor=${cursor}` : ''}`,
      );
      seen.push(...page.entries);
      sizes.push(page.entries.length);
      cursor = page.nextCursor;
      // รายการใหม่ที่เข้ามาระหว่างดูต้องไม่ทำให้หน้าถัดไปเลื่อน
      await add(shopId, 'a.new', '2026-03-10T10:00:00.000Z');
    } while (cursor);
    expect(sizes).toEqual([50, 50, 25]);
    expect(new Set(seen.map((entry) => entry.id)).size).toBe(125);
    const groups = seen.map((entry) => Math.floor(Number(entry.action.slice(2)) / 40));
    expect(groups).toEqual(groups.toSorted((a, b) => b - a));
  });

  it('รายการพอดีหนึ่งหน้าไม่มีหน้าถัดไป', async () => {
    const { owner, shopId } = await openShop();
    for (let n = 0; n < 50; n += 1) await add(shopId, 'a.b', '2026-03-10T09:00:00.000Z');
    const page = await logs(owner, 'from=2026-03-10&to=2026-03-10');
    expect(page.entries).toHaveLength(50);
    expect(page.nextCursor).toBeNull();
  });

  it('cursor และรหัสพนักงานของอีกร้านไม่ให้ข้อมูลใด', async () => {
    const [mine, other] = [await openShop(), await openShop()];
    await add(mine.shopId, 'a.mine', '2026-03-10T09:00:00.000Z', mine.ownerId);
    await add(other.shopId, 'a.other', '2026-03-10T10:00:00.000Z', other.ownerId);
    const day = 'from=2026-03-10&to=2026-03-10';
    const cursor = (await logs(other.owner, day)).entries[0]?.id;
    expect(await actions(mine.owner, `${day}&cursor=${cursor}`)).toEqual([]);
    expect(await actions(mine.owner, `${day}&staff_id=${other.ownerId}`)).toEqual([]);
    expect(await actions(mine.owner, day)).toEqual(['a.mine']);
  });

  it('คำค้นที่ผิดรูปแบบได้ 400', async () => {
    const { owner } = await openShop();
    for (const query of [
      '',
      'from=2026-02-30',
      'from=2020-01-01',
      'from=0000-01-01&to=0000-01-01',
      'from=2026-03-10&to=2026-03-09',
      'from=2026-03-10&to=2026-03-10&topic=secret',
      'from=2026-03-10&to=2026-03-10&cursor=1',
      'from=2026-03-10&from=2026-03-11',
    ]) {
      expect((await owner.get(`/v1/audit-logs?${query}`)).status, query).toBe(400);
    }
  });

  it('คนขายที่ใช้เครื่องเปิดไม่ได้ เจ้าของที่ใส่ PIN บนเครื่องเปิดได้', async () => {
    const { owner, registerId, ownerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    const url = '/v1/audit-logs?from=2026-03-10&to=2026-03-10';
    expect((await device.get(url)).body.code).toBe('owner_required');
    await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
    expect((await device.get(url)).status).toBe(200);
  });

  it('API แก้หรือลบประวัติไม่ได้ แม้มีคำสั่ง SQL หลุดเข้าไป', async () => {
    const { shopId } = await openShop();
    for (const text of [
      "UPDATE pos.audit_logs SET action = 'x'",
      'DELETE FROM pos.audit_logs',
      'TRUNCATE pos.audit_logs',
    ]) {
      const change = database.withShop(shopId, (tx) => tx.query(text));
      await expect(change, text).rejects.toThrow('permission denied');
    }
    const paths = server.app.apiRoutes.filter((route) => route.url.includes('audit'));
    expect(paths.map((route) => route.method).sort()).toEqual(['GET', 'HEAD']);
  });
});
