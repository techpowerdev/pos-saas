import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { type Client, createHelpers, ownerPin, startApp } from './account-client.ts';
import { addProduct, admin, createTills, sale, sendOne } from './till.ts';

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
const setup = async (client = owner) => (await client.get('/v1/shop/setup')).body;
const settings = async (client = owner) => (await client.get('/v1/shop/settings')).body;
const change = (values: object, client = owner) => client.patch('/v1/shop/settings', values);
const history = () =>
  admin<{ before: object; after: object }>(
    `SELECT before, after FROM pos.audit_logs
     WHERE shop_id = $1 AND action = 'shop.update_settings' ORDER BY id`,
    [shop.shopId],
  );

describe('สถานะการตั้งค่าร้าน', () => {
  it('ร้านใหม่ยังไม่มีอะไร และเปลี่ยนตามที่ตั้งจริง', async () => {
    const empty = {
      businessType: 'cafe',
      productCount: 0,
      hasDevice: false,
      hasPromptpay: false,
      hasTaxId: false,
      staffCount: 1,
      hasSold: false,
    };
    expect(await setup()).toEqual(empty);

    await addProduct(shop.shopId);
    const gone = await addProduct(shop.shopId);
    await admin('UPDATE pos.products SET archived_at = now() WHERE id = $1', [gone]);
    const { deviceId } = await enroll(owner, shop.registerId);
    await owner.put('/v1/shop/promptpay', {
      promptpay: { id: '0000000000001', accountName: 'ร้านสมมติ' },
    });
    await owner.put('/v1/shop/tax-profile', { taxId: '1234567890121' });
    await owner.post('/v1/staff', { name: 'คนขาย', pin: '4829' });
    const ready = {
      ...empty,
      productCount: 1,
      hasDevice: true,
      hasPromptpay: true,
      hasTaxId: true,
      staffCount: 2,
    };
    expect(await setup()).toEqual(ready);

    await owner.post(`/v1/devices/${deviceId}/revoke`);
    expect(await setup()).toEqual({ ...ready, hasDevice: false });
  });

  it('รู้ว่าขายแล้วเมื่อเซิร์ฟเวอร์ได้รับบิลแรก และไม่กระทบร้านอื่น', async () => {
    const till = await openTill();
    expect((await setup(till.owner)).hasSold).toBe(false);
    expect(await sendOne(till, sale(till))).toMatchObject({ status: 'applied' });
    expect((await setup(till.owner)).hasSold).toBe(true);
    expect((await setup()).hasSold).toBe(false);
  });

  it('เครื่องขายที่ไม่มีสิทธิ์เจ้าของดูและแก้ไม่ได้ ใส่ PIN เจ้าของแล้วได้', async () => {
    const { device } = await enroll(owner, shop.registerId);
    const refused = { status: 401, body: { code: 'owner_required' } };
    expect(await device.get('/v1/shop/setup')).toMatchObject(refused);
    expect(await change({ businessType: 'retail' }, device)).toMatchObject(refused);
    await device.post('/v1/auth/pin', { staffId: shop.ownerId, pin: ownerPin });
    expect((await change({ businessType: 'retail' }, device)).status).toBe(200);
    expect((await setup(device)).businessType).toBe('retail');
  });
});

describe('ประเภทร้านและเลขคิว', () => {
  it('แก้ทีละช่อง ช่องอื่นคงเดิม และประวัติบอกเฉพาะที่เปลี่ยน', async () => {
    const start = {
      discountCapBp: 1000,
      businessType: 'cafe',
      usesQueue: null,
      usesTables: false,
      serviceChargeBp: 0,
    };
    expect(await settings()).toEqual(start);
    expect((await change({ businessType: 'retail' })).body).toEqual({
      ...start,
      businessType: 'retail',
    });
    await change({ usesQueue: true });
    await change({ usesQueue: false });
    // คำขอของแอปรุ่นเดิม
    await change({ discountCapBp: 500 });
    expect(await settings()).toEqual({
      discountCapBp: 500,
      businessType: 'retail',
      usesQueue: false,
      usesTables: false,
      serviceChargeBp: 0,
    });
    expect(await history()).toEqual([
      { before: { business_type: 'cafe' }, after: { business_type: 'retail' } },
      { before: { uses_queue: null }, after: { uses_queue: true } },
      { before: { uses_queue: true }, after: { uses_queue: false } },
      { before: { discount_cap_bp: 1000 }, after: { discount_cap_bp: 500 } },
    ]);
  });

  it('ส่งค่าเดิมซ้ำไม่สร้างประวัติ และค่าอื่นของร้านไม่หาย', async () => {
    await admin(
      `UPDATE pos.shops SET modules = '{"tables":true}', settings = '{"receipt_footer":"ขอบคุณ"}'
       WHERE id = $1`,
      [shop.shopId],
    );
    await change({ usesQueue: false });
    await change({ usesQueue: false, businessType: 'cafe', discountCapBp: 1000 });
    const rows = await admin('SELECT modules, settings FROM pos.shops WHERE id = $1', [
      shop.shopId,
    ]);
    expect(rows).toEqual([
      { modules: { tables: true, queue: false }, settings: { receipt_footer: 'ขอบคุณ' } },
    ]);
    expect(await history()).toHaveLength(1);
  });

  it('เครื่องขายดึงค่าใหม่ได้ในรอบถัดไป และค่าที่ใช้ไม่ได้ถูกปฏิเสธ', async () => {
    const { device } = await enroll(owner, shop.registerId);
    const first = (await device.get('/v1/sync/pull?from=0')).body;
    await change({ businessType: 'service', usesQueue: true });
    const next = (await device.get(`/v1/sync/pull?from=${first.to}`)).body;
    expect(next.shops).toMatchObject([{ businessType: 'service', modules: { queue: true } }]);

    for (const wrong of [
      {},
      { businessType: 'restaurant' },
      { usesQueue: null },
      { name: 'ใหม่' },
    ]) {
      expect((await change(wrong)).status, JSON.stringify(wrong)).toBe(400);
    }
    expect((await settings()).businessType).toBe('service');
  });

  it('แก้ค่าร้านและพร้อมเพย์พร้อมกับแก้พนักงาน ไม่รอกันเองจนล้ม', async () => {
    const { body: person } = await owner.post('/v1/staff', { name: 'ฝน', pin: '4829' });
    for (let round = 0; round < 15; round += 1) {
      const replies = await Promise.all([
        change({ usesQueue: round % 2 === 0 }, owner.copy()),
        owner.copy().put('/v1/shop/promptpay', {
          promptpay: { id: '0000000000001', accountName: `ร้านสมมติ ${round}` },
        }),
        ...['ก', 'ข', 'ค'].map((name) =>
          owner.copy().patch(`/v1/staff/${person.id}`, { name: `${name}${round}` }),
        ),
      ]);
      expect(replies.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
    }
  });

  it('สองคนแก้คนละช่องพร้อมกัน ได้ครบทั้งสองช่อง', async () => {
    await Promise.all([
      change({ businessType: 'retail' }, owner.copy()),
      change({ usesQueue: true }, owner.copy()),
      change({ discountCapBp: 0 }, owner.copy()),
    ]);
    expect(await settings()).toEqual({
      discountCapBp: 0,
      businessType: 'retail',
      usesQueue: true,
      usesTables: false,
      serviceChargeBp: 0,
    });
  });
});
