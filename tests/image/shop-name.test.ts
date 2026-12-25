import { randomUUID } from 'node:crypto';
import type { PullResponse, RefundCreate } from '@pos/core';
import { afterAll, describe, expect, it } from 'vitest';
import { createHelpers, ownerPin, startApp } from './account-client.ts';
import { addProduct, admin, createTills, now, sale, sendOne, seriesOf, type Till } from './till.ts';

const server = startApp();
const helpers = createHelpers(server);
const { openShop, enroll } = helpers;
const { openTill, prepareTill } = createTills(helpers);
afterAll(server.close);

const url = '/v1/shop/name';
const APPLIED = { status: 'applied', errorCode: null };
const logsOf = (shopId: string) =>
  admin(
    `SELECT actor_staff_id, before, after FROM pos.audit_logs
     WHERE shop_id = $1 AND action = 'shop.update_name' ORDER BY occurred_at`,
    [shopId],
  );
const namesOf = async (shopId: string) =>
  (
    await admin<{ shop_name: string }>(
      'SELECT shop_name FROM pos.documents WHERE shop_id = $1 ORDER BY issued_at',
      [shopId],
    )
  ).map(({ shop_name }) => shop_name);
/** บิลที่เครื่องออกด้วยชื่อที่ถืออยู่ */
const namedSale = (till: Till, shopName: string) => {
  const operation = sale(till);
  operation.payload.document.shopName = shopName;
  return operation;
};

describe('แก้ชื่อร้าน', () => {
  it('แก้แล้วเครื่องได้ชื่อใหม่ และมีประวัติเฉพาะเมื่อชื่อเปลี่ยน', async () => {
    const till = await openTill();
    const { owner, shopId, staffId } = till;
    const { name: first } = (await owner.get(url)).body;
    for (const name of [' ชื่อใหม่ ', 'ชื่อใหม่', 'ชื่อที่สาม']) {
      const reply = await owner.put(url, { name });
      expect(reply.status).toBe(200);
      expect(reply.body).toEqual({ name: name.trim(), vatRegistered: false });
    }
    expect((await owner.get('/v1/me')).body.owner.shop.name).toBe('ชื่อที่สาม');
    expect((await till.client.get('/v1/device')).body.shop.name).toBe('ชื่อที่สาม');
    const pulled = (await till.client.get('/v1/sync/pull?from=0')).body as PullResponse;
    expect(pulled.shops.map(({ name }) => name)).toEqual(['ชื่อที่สาม']);
    expect(await logsOf(shopId)).toEqual([
      { actor_staff_id: staffId, before: { name: first }, after: { name: 'ชื่อใหม่' } },
      { actor_staff_id: staffId, before: { name: 'ชื่อใหม่' }, after: { name: 'ชื่อที่สาม' } },
    ]);
  });

  it('คนขาย เครื่อง และเจ้าของที่เข้าด้วย PIN แก้ไม่ได้ และไม่รับข้อมูลผิด', async () => {
    const { owner, registerId, shopId, ownerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    expect((await device.get(url)).body.code).toBe('owner_required');
    expect((await device.put(url, { name: 'ก' })).body.code).toBe('owner_required');
    await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
    expect((await device.get(url)).status).toBe(200);
    expect((await device.put(url, { name: 'ก' })).body.code).toBe('otp_required');
    const wrong = [{}, { name: ' ' }, { name: 'ก'.repeat(121) }, { name: 1 }, { name: null }];
    for (const body of [...wrong, { name: 'ก', vatRegistered: true }]) {
      expect((await owner.put(url, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(await logsOf(shopId)).toEqual([]);
  });

  it('แก้พร้อมกันหลายคำขอ ประวัติต่อกันครบ และไม่รอกันเองกับงานอื่น', async () => {
    const { owner, shopId } = await openShop();
    const { body: person } = await owner.post('/v1/staff', { name: 'ฝน', pin: '4829' });
    for (let round = 0; round < 10; round += 1) {
      const replies = await Promise.all([
        ...['ก', 'ข'].map((name) => owner.copy().put(url, { name: `${name}${round}` })),
        owner.copy().patch(`/v1/staff/${person.id}`, { name: `คน${round}` }),
        owner.copy().patch('/v1/shop/settings', { usesQueue: round % 2 === 0 }),
      ]);
      expect(replies.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    }
    const logs = (await logsOf(shopId)) as { before: object; after: object }[];
    expect(logs).toHaveLength(20);
    // ชื่อก่อนแก้ของทุกครั้งคือชื่อหลังแก้ของอีกครั้งหนึ่ง ไม่มีครั้งไหนอ่านค่าเก่า
    const sorted = (values: object[]) => values.map((value) => JSON.stringify(value)).sort();
    const last = (await owner.get(url)).body.name;
    const after = [...sorted(logs.map((log) => log.after))];
    after.splice(after.indexOf(JSON.stringify({ name: last })), 1);
    const before = sorted(logs.map((log) => log.before));
    expect(before.filter((value) => after.includes(value))).toEqual(after);
  });
});

describe('ชื่อร้านบนเอกสาร', () => {
  it('เก็บชื่อที่อยู่บนใบจริง ใบเก่าไม่เปลี่ยน และรับบิลจากแอปรุ่นก่อน', async () => {
    const shop = await openShop();
    const till = await prepareTill(shop, await addProduct(shop.shopId));
    await till.owner.put(url, { name: 'ชื่อแรก' });
    const sold = namedSale(till, 'ชื่อแรก');
    expect(await sendOne(till, sold)).toMatchObject(APPLIED);
    await till.owner.put(url, { name: 'ชื่อสอง' });
    // เครื่องที่ไม่มีเน็ตยังออกใบด้วยชื่อแรก
    expect(await sendOne(till, namedSale(till, 'ชื่อแรก'))).toMatchObject(APPLIED);
    expect(await sendOne(till, namedSale(till, 'ชื่อสอง'))).toMatchObject(APPLIED);
    expect(await sendOne(till, sale(till))).toMatchObject(APPLIED);
    expect(await namesOf(shop.shopId)).toEqual(['ชื่อแรก', 'ชื่อแรก', 'ชื่อสอง', 'ชื่อสอง']);

    const { payload: order } = sold;
    const at = now();
    const refund: RefundCreate = {
      orderId: sold.entityId,
      shiftId: till.shiftId,
      kind: 'void',
      reason: 'wrong_item',
      method: 'cash',
      staffId: till.staffId,
      approvedBy: till.staffId,
      refundedAt: at,
      businessDate: order.businessDate,
      totalSatang: order.totalSatang,
      lines: order.lines.map(({ qtyMilli, netSatang }, index) => ({
        ...{ lineNo: index + 1, qtyMilli, netSatang, restock: true },
        ...{ refundedQtyMilli: 0, refundedSatang: 0 },
      })),
      document: {
        id: randomUUID(),
        seriesId: await seriesOf(till.deviceId, 'refund_slip'),
        docNo: 1,
        taxProfileId: till.taxProfileId,
        shopName: 'ชื่อสอง',
        issuedAt: at,
      },
    };
    const operation = { opId: randomUUID(), seq: till.nextSeq(), type: 'refund.create' };
    const sent = { ...operation, entityId: randomUUID(), occurredAt: at, payload: refund };
    expect(await sendOne(till, sent)).toMatchObject(APPLIED);
    const slips = await admin(
      `SELECT shop_name FROM pos.documents WHERE shop_id = $1 AND doc_type = 'refund_slip'`,
      [shop.shopId],
    );
    expect(slips).toEqual([{ shop_name: 'ชื่อสอง' }]);
  });
});
