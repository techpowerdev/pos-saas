import { randomUUID } from 'node:crypto';
import {
  type DiningTable,
  type DiningTableList,
  MAX_TABLES,
  type OrderCreate,
  serverBillSchema,
} from '@pos/core';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { type Client, createHelpers, ownerPin, startApp } from './account-client.ts';
import {
  admin,
  bangkokDate,
  createTills,
  daysFromNow,
  now,
  type Send,
  sale,
  sendOne,
} from './till.ts';

const server = startApp();
const helpers = createHelpers(server);
const { openShop, enroll } = helpers;
const { openTill } = createTills(helpers);
afterAll(server.close);

type Shop = Awaited<ReturnType<typeof openShop>>;
let shop: Shop;
let owner: Client;
beforeEach(async () => {
  shop = await openShop();
  owner = shop.owner;
});

const newTables = (names: string[], zone: string | null = null) =>
  names.map((name) => ({ id: randomUUID(), name, zone }));
const post = (tables: object[], client = owner) => client.post('/v1/tables', { tables });
async function add(names: string[], client = owner): Promise<DiningTable[]> {
  const { status, body } = await post(newTables(names), client);
  expect(status, JSON.stringify(body)).toBe(201);
  return (body as DiningTableList).tables;
}
const list = async (client = owner) =>
  ((await client.get('/v1/tables')).body as DiningTableList).tables;
const names = async (client = owner) => (await list(client)).map(({ name }) => name);
const edit = ({ id, rev }: Pick<DiningTable, 'id' | 'rev'>, change: object, client = owner) =>
  client.patch(`/v1/tables/${id}`, { rev, ...change });
const reorder = (ids: string[], client = owner) => client.put('/v1/tables/order', { ids });
const history = (shopId = shop.shopId) =>
  admin<{ action: string; before: object | null; after: object | null }>(
    `SELECT action, before, after FROM pos.audit_logs
     WHERE shop_id = $1 AND entity = 'table' ORDER BY id`,
    [shopId],
  );

describe('เพิ่มโต๊ะ', () => {
  it('เพิ่มหลายโต๊ะตามลำดับ ส่งซ้ำพร้อมกันได้ชุดเดียว และประวัติมีรายการเดียว', async () => {
    const tables = newTables(['โต๊ะ 1', 'โต๊ะ 2', 'โต๊ะ 10'], 'ในร้าน');
    const replies = await Promise.all(Array.from({ length: 5 }, () => post(tables, owner.copy())));
    expect(replies.map(({ status }) => status)).toEqual([201, 201, 201, 201, 201]);
    expect(await list()).toMatchObject(tables);
    expect(await history()).toEqual([{ action: 'table.create', before: null, after: { tables } }]);
    await add(['บาร์']);
    expect(await names()).toEqual(['โต๊ะ 1', 'โต๊ะ 2', 'โต๊ะ 10', 'บาร์']);
  });

  it('ชื่อซ้ำกับโต๊ะที่ใช้อยู่ไม่ได้ และไม่เพิ่มบางส่วน', async () => {
    const [first] = await add(['โต๊ะ 1']);
    const reply = await post(newTables(['โต๊ะ 2', 'โต๊ะ 1'], 'สวน'));
    expect(reply).toMatchObject({ status: 409, body: { code: 'table_name_taken' } });
    expect(await names()).toEqual(['โต๊ะ 1']);
    if (first) await edit(first, { archived: true });
    await add(['โต๊ะ 1']);
    expect(await names()).toEqual(['โต๊ะ 1']);
  });

  it('ส่งซ้ำด้วยค่าที่ต่างจากที่บันทึกไว้ หรือหลังเลิกใช้แล้ว บอกให้ตรวจและไม่เปลี่ยนอะไร', async () => {
    const tables = newTables(['โต๊ะ 1', 'โต๊ะ 2'], 'ในร้าน');
    await post(tables);
    const refused = { status: 409, body: { code: 'tables_already_added' } };
    const inGarden = tables.map((table) => ({ ...table, zone: 'สวน' }));
    expect(await post([...inGarden, ...newTables(['โต๊ะ 3'], 'สวน')])).toMatchObject(refused);
    expect(await list()).toMatchObject(tables);
    expect(await list()).toHaveLength(2);

    // ช่วงที่ยาวขึ้นด้วยค่าเดิม เพิ่มเฉพาะโต๊ะที่ยังไม่มี
    expect((await post([...tables, ...newTables(['โต๊ะ 3'], 'ในร้าน')])).status).toBe(201);
    expect(await names()).toEqual(['โต๊ะ 1', 'โต๊ะ 2', 'โต๊ะ 3']);

    const [first] = await list();
    if (first) await edit(first, { archived: true });
    expect(await post(tables)).toMatchObject(refused);
    expect(await names()).toEqual(['โต๊ะ 2', 'โต๊ะ 3']);
  });

  it('ชื่อที่ต่างกันแค่เว้นวรรคถือว่าซ้ำ และแก้เว้นวรรคของโต๊ะเดิมได้', async () => {
    const [table, other] = await add(['โต๊ะ  1', 'บาร์']);
    if (!table || !other) throw new Error('ไม่มีโต๊ะ');
    for (const name of ['โต๊ะ 1', 'โต๊ะ1', 'โต๊ะ\u200b 1']) {
      const reply = await post(newTables([name]));
      expect(reply).toMatchObject({ status: 409, body: { code: 'table_name_taken' } });
      expect(reply.body.message).toContain('“โต๊ะ  1”');
    }
    expect(await edit(other, { name: 'โต๊ะ1', zone: null })).toMatchObject({
      status: 409,
      body: { code: 'table_name_taken' },
    });
    expect((await edit(table, { name: 'โต๊ะ 1', zone: null })).status).toBe(200);
    expect(await names()).toEqual(['โต๊ะ 1', 'บาร์']);
  });

  it('รวมแล้วเกินเพดานไม่ได้ แม้เพิ่มพร้อมกัน', async () => {
    const batch = (start: number) =>
      newTables(Array.from({ length: MAX_TABLES / 2 }, (_, index) => `${start + index}`));
    await post(batch(1000));
    const replies = await Promise.all([
      post(batch(2000), owner.copy()),
      post(batch(3000), owner.copy()),
    ]);
    expect(replies.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(replies.find(({ status }) => status === 409)?.body.code).toBe('too_many_tables');
    expect(await list()).toHaveLength(MAX_TABLES);
  });
});

describe('แก้โต๊ะ', () => {
  it('แก้ชื่อและโซน ค่าเดิมไม่สร้างประวัติ และคนที่แก้จากค่าเก่าถูกปฏิเสธ', async () => {
    const [table, other] = await add(['โต๊ะ 1', 'โต๊ะ 2']);
    if (!table || !other) throw new Error('ไม่มีโต๊ะ');
    const { body: saved } = await edit(table, { name: 'บาร์', zone: 'สวน' });
    expect(saved).toEqual({ id: table.id, rev: expect.any(Number), name: 'บาร์', zone: 'สวน' });
    expect(saved.rev).toBeGreaterThan(table.rev);
    expect(await edit(saved, { name: 'บาร์', zone: 'สวน' })).toMatchObject({ body: saved });
    expect(await edit(table, { name: 'ใหม่', zone: null })).toMatchObject({
      status: 409,
      body: { code: 'table_changed' },
    });
    expect(await edit(other, { name: 'บาร์', zone: null })).toMatchObject({
      status: 409,
      body: { code: 'table_name_taken' },
    });
    expect((await history()).slice(1)).toEqual([
      {
        action: 'table.update',
        before: { name: 'โต๊ะ 1', zone: null },
        after: { name: 'บาร์', zone: 'สวน' },
      },
    ]);
  });

  it('เรียงใหม่ต้องส่งครบทุกโต๊ะ และแถวที่ไม่ขยับไม่ถูกดึงซ้ำ', async () => {
    const [a, b, c] = await add(['ก', 'ข', 'ค']);
    if (!a || !b || !c) throw new Error('ไม่มีโต๊ะ');
    for (const wrong of [
      [a.id, b.id],
      [a.id, b.id, b.id],
      [a.id, b.id, randomUUID()],
    ]) {
      expect((await reorder(wrong)).status).toBe(409);
    }
    expect((await reorder([a.id, b.id, c.id])).status).toBe(200);
    expect(await history()).toHaveLength(1);
    const { body } = await reorder([a.id, c.id, b.id]);
    expect(body.tables.map(({ name }: DiningTable) => name)).toEqual(['ก', 'ค', 'ข']);
    expect(body.tables[0].rev).toBe(a.rev);
    expect((await history()).map(({ action }) => action)).toEqual([
      'table.create',
      'table.reorder',
    ]);
  });

  it('เลิกใช้แล้วหายจากรายการ แก้ต่อไม่ได้ และเครื่องขายได้แถวที่เลิกใช้', async () => {
    const { device } = await enroll(owner, shop.registerId);
    const [table] = await add(['โต๊ะ 1']);
    if (!table) throw new Error('ไม่มีโต๊ะ');
    const { body: first } = await device.get('/v1/sync/pull?from=0');
    expect(first.diningTables).toMatchObject([
      { id: table.id, name: 'โต๊ะ 1', zone: null, archivedAt: null, sortOrder: 0 },
    ]);
    await edit(table, { archived: true });
    expect(await list()).toEqual([]);
    expect(await edit(table, { archived: true })).toMatchObject({
      status: 404,
      body: { code: 'table_not_found' },
    });
    const { body: next } = await device.get(`/v1/sync/pull?from=${first.to}`);
    expect(next.diningTables).toMatchObject([{ id: table.id, archivedAt: expect.any(String) }]);
  });
});

describe('สิทธิ์', () => {
  it('เครื่องขายที่ไม่มีสิทธิ์เจ้าของทำอะไรกับโต๊ะไม่ได้ ใส่ PIN เจ้าของแล้วได้', async () => {
    const { device } = await enroll(owner, shop.registerId);
    const [table] = await add(['โต๊ะ 1']);
    if (!table) throw new Error('ไม่มีโต๊ะ');
    const refused = { status: 401, body: { code: 'owner_required' } };
    expect(await device.get('/v1/tables')).toMatchObject(refused);
    expect(await post(newTables(['โต๊ะ 2']), device)).toMatchObject(refused);
    expect(await edit(table, { archived: true }, device)).toMatchObject(refused);
    expect(await reorder([table.id], device)).toMatchObject(refused);
    await device.post('/v1/auth/pin', { staffId: shop.ownerId, pin: ownerPin });
    expect((await edit(table, { archived: true }, device)).status).toBe(200);
  });

  it('ร้านอื่นไม่เห็นและแก้โต๊ะของร้านนี้ไม่ได้ แม้ใช้รหัสเดียวกัน', async () => {
    const other = await openShop();
    const tables = newTables(['โต๊ะ 1']);
    await post(tables);
    const [table] = await list();
    if (!table) throw new Error('ไม่มีโต๊ะ');
    expect(await list(other.owner)).toEqual([]);
    expect((await edit(table, { archived: true }, other.owner)).status).toBe(404);
    expect((await reorder([table.id], other.owner)).status).toBe(409);
    // รหัสเดียวกันในอีกร้านเป็นคนละโต๊ะ
    await post([{ ...tables[0], name: 'ของร้านอื่น' }], other.owner);
    expect(await names(other.owner)).toEqual(['ของร้านอื่น']);
    expect(await names()).toEqual(['โต๊ะ 1']);
  });
});

it('เปิดใช้โต๊ะแล้วเครื่องขายได้ค่า และค่าอื่นของร้านไม่หาย', async () => {
  const { device } = await enroll(owner, shop.registerId);
  const { body: first } = await device.get('/v1/sync/pull?from=0');
  await owner.patch('/v1/shop/settings', { usesQueue: true });
  const { body } = await owner.patch('/v1/shop/settings', { usesTables: true });
  expect(body).toMatchObject({ usesQueue: true, usesTables: true });
  const { body: next } = await device.get(`/v1/sync/pull?from=${first.to}`);
  expect(next.shops).toMatchObject([{ modules: { queue: true, tables: true } }]);
});

it('ตั้งค่าบริการแล้วเครื่องขายได้ค่า ค่าอื่นไม่หาย และคนขายหรือร้านอื่นเปลี่ยนไม่ได้', async () => {
  const { device } = await enroll(owner, shop.registerId);
  await owner.patch('/v1/shop/settings', { usesTables: true });
  const { body } = await owner.patch('/v1/shop/settings', { serviceChargeBp: 1000 });
  expect(body).toMatchObject({ usesTables: true, serviceChargeBp: 1000 });
  const { body: pulled } = await device.get('/v1/sync/pull?from=0');
  expect(pulled.shops).toMatchObject([{ modules: { tables: true, service_charge_bp: 1000 } }]);
  // คนขายใช้เครื่องที่จับคู่ไว้ ไม่มีการเข้าใช้ของเจ้าของ
  const refused = await device.patch('/v1/shop/settings', { serviceChargeBp: 0 });
  expect(refused.body.code).toBe('owner_required');
  for (const serviceChargeBp of [750, 2000, -1]) {
    expect((await owner.patch('/v1/shop/settings', { serviceChargeBp })).status).toBe(400);
  }
  const other = await openShop();
  await other.owner.patch('/v1/shop/settings', { serviceChargeBp: 300 });
  const { body: kept } = await owner.get('/v1/shop/settings');
  expect(kept).toMatchObject({ serviceChargeBp: 1000 });
  const { body: stopped } = await owner.patch('/v1/shop/settings', { serviceChargeBp: 0 });
  expect(stopped).toMatchObject({ usesTables: true, serviceChargeBp: 0 });
  const audits = await admin(
    `SELECT before->'service_charge_bp' AS before, after->'service_charge_bp' AS after
     FROM pos.audit_logs
     WHERE shop_id = $1 AND action = 'shop.update_settings' AND after ? 'service_charge_bp'
     ORDER BY occurred_at`,
    [shop.shopId],
  );
  expect(audits).toEqual([
    { before: 0, after: 1000 },
    { before: 1000, after: 0 },
  ]);
});

describe('บิลและประวัติของโต๊ะ', () => {
  const orderOf = async (id: string) =>
    (
      await admin('SELECT table_id, table_name, channel, queue_no FROM pos.orders WHERE id = $1', [
        id,
      ])
    )[0];

  it('เก็บชื่อ ณ เวลาขาย แก้ชื่อหรือเลิกใช้แล้วบิลเก่าไม่เปลี่ยน และรับบิลของโต๊ะที่เลิกใช้แล้ว', async () => {
    const till = await openTill();
    const [table] = await add(['โต๊ะ 5'], till.owner);
    if (!table) throw new Error('ไม่มีโต๊ะ');
    const atTable = () =>
      sale(till, {
        channel: 'dine_in',
        queueNo: null,
        table: { id: table.id, name: 'โต๊ะ 5' },
      });
    const first = atTable();
    expect(await sendOne(till, first)).toMatchObject({ status: 'applied' });
    const { body: renamed } = await edit(table, { name: 'บาร์', zone: null }, till.owner);
    await edit(renamed, { archived: true }, till.owner);
    const late = atTable();
    expect(await sendOne(till, late)).toMatchObject({ status: 'applied' });
    const saved = {
      table_id: table.id,
      table_name: 'โต๊ะ 5',
      channel: 'dine_in',
      queue_no: null,
    };
    expect([await orderOf(first.entityId), await orderOf(late.entityId)]).toEqual([saved, saved]);
    // หน้าบิลของเครื่องอื่นเห็นชื่อเดิม และบิลที่ไม่มีโต๊ะยังเปิดได้
    const counter = sale(till);
    await sendOne(till, counter);
    const lookUp = async ({ payload }: ReturnType<typeof sale>) => {
      const documentNo = `R01A-${String(payload.document.docNo).padStart(6, '0')}`;
      const { body } = await till.client.get(`/v1/orders?document_no=${documentNo}`);
      return serverBillSchema.parse(body).order.table;
    };
    expect(await lookUp(first)).toEqual({ id: table.id, name: 'โต๊ะ 5' });
    expect(await lookUp(counter)).toBeNull();
  });

  it('บิลที่ไม่มีโต๊ะจากแอปรุ่นก่อนยังรับได้ และบิลที่อ้างโต๊ะของร้านอื่นถูกกัก', async () => {
    const till = await openTill();
    const old = sale(till);
    expect(await sendOne(till, old)).toMatchObject({ status: 'applied' });
    expect(await orderOf(old.entityId)).toMatchObject({ table_id: null, table_name: null });
    const [foreign] = await add(['โต๊ะ 1']);
    const table = { id: foreign?.id ?? '', name: 'โต๊ะ 1' };
    const bad = sale(till, { channel: 'dine_in', queueNo: null, table });
    expect(await sendOne(till, bad)).toMatchObject({
      status: 'quarantined',
      errorCode: 'missing_reference',
    });
    expect(await orderOf(bad.entityId)).toBeUndefined();
  });

  it('รับค่าบริการตามอัตราของบิลแม้ไม่ตรงกับร้าน และลงประวัติเมื่อคนขายไม่คิด', async () => {
    const till = await openTill();
    const [table] = await add(['โต๊ะ 5'], till.owner);
    const atTable = {
      channel: 'dine_in',
      queueNo: null,
      table: { id: table?.id ?? '', name: 'โต๊ะ 5' },
    };
    const lines = [
      { unitPriceSatang: 48_500, modifiersSatang: 0, qtyMilli: 1000, taxCategory: 'vat' },
    ] as const;
    const charged = sale(till, atTable as Partial<OrderCreate>, { lines, serviceChargeBp: 1000 });
    expect(await sendOne(till, charged)).toMatchObject({ status: 'applied' });
    const waived = sale(till, { ...atTable, waivedServiceChargeBp: 1000 } as Partial<OrderCreate>, {
      lines,
    });
    expect(await sendOne(till, waived)).toMatchObject({ status: 'applied' });
    const totals = await admin(
      `SELECT id, service_charge_satang::int AS charge, total_satang::int AS total
       FROM pos.orders WHERE shop_id = $1 ORDER BY total_satang DESC`,
      [till.shopId],
    );
    expect(totals).toEqual([
      { id: charged.entityId, charge: 4850, total: 53_350 },
      { id: waived.entityId, charge: 0, total: 48_500 },
    ]);
    const audits = await admin(
      `SELECT entity_id, actor_staff_id, after FROM pos.audit_logs
       WHERE shop_id = $1 AND action = 'order.waive_service_charge'`,
      [till.shopId],
    );
    expect(audits).toEqual([
      {
        entity_id: waived.entityId,
        actor_staff_id: till.staffId,
        after: {
          receipt_no: expect.stringMatching(/^R01A-\d{6}$/),
          table_name: 'โต๊ะ 5',
          service_charge_bp: 1000,
          service_charge_satang: 4850,
        },
      },
    ]);
  });

  it('ประวัติยกเลิกบอกโต๊ะ เหตุผล จำนวน และยอด ส่งซ้ำได้รายการเดียว', async () => {
    const till = await openTill();
    const occurredAt = new Date(Date.now() - 3_600_000).toISOString();
    const common = {
      staffId: till.staffId,
      tableName: 'โต๊ะ 5',
      reason: 'food_problem',
      totalSatang: 13_000,
    };
    const cancel = (payload: object): Send => ({
      opId: randomUUID(),
      seq: till.nextSeq(),
      type: 'audit.append',
      entityId: randomUUID(),
      occurredAt,
      payload: { ...common, ...payload },
    });
    const item = cancel({
      action: 'ticket.cancel_item',
      itemName: 'ลาเต้',
      unitName: 'แก้ว',
      qtyMilli: 2000,
    });
    expect(await sendOne(till, item)).toMatchObject({ status: 'applied' });
    expect(await sendOne(till, item)).toMatchObject({ status: 'duplicate' });
    const whole = cancel({ action: 'ticket.cancel', itemCount: 3 });
    expect(await sendOne(till, whole)).toMatchObject({ status: 'applied' });

    const from = bangkokDate(daysFromNow(-1));
    const { body } = await till.owner.get(`/v1/audit-logs?from=${from}&topic=money`);
    const tickets = body.entries.filter(({ action }: { action: string }) =>
      action.startsWith('ticket.'),
    );
    const { staffId: _, ...after } = common;
    expect(tickets).toHaveLength(2);
    expect(tickets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'ticket.cancel_item',
          after: { ...after, itemName: 'ลาเต้', unitName: 'แก้ว', qtyMilli: 2000 },
          occurredAt,
        }),
        expect.objectContaining({ action: 'ticket.cancel', after: { ...after, itemCount: 3 } }),
      ]),
    );
    const bad = {
      ...cancel({ action: 'ticket.cancel', itemCount: 3, reason: 'x' }),
      occurredAt: now(),
    };
    expect(await sendOne(till, bad)).toMatchObject({
      status: 'quarantined',
      errorCode: 'invalid_payload',
    });
  });
});
