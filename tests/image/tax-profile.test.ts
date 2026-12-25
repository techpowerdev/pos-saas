import { randomUUID } from 'node:crypto';
import {
  composeReceipt,
  findTaxProfile,
  type PullResponse,
  type ReceiptSource,
  receiptText,
} from '@pos/core';
import { afterAll, describe, expect, it } from 'vitest';
import { Client, createHelpers, newPhone, newShop, ownerPin, startApp } from './account-client.ts';
import { admin, createTills, sale, sendOne, type Till } from './till.ts';

const server = startApp();
const helpers = createHelpers(server);
const { openShop, enroll, signIn } = helpers;
const { openTill } = createTills(helpers);
afterAll(server.close);

const url = '/v1/shop/tax-profile';
const first = '1234567890121';
const second = '0000000000001';
const rowsOf = (shopId: string) =>
  admin<{ vat_registered: boolean; tax_id: string | null }>(
    `SELECT vat_registered, tax_id FROM pos.shop_tax_profiles WHERE shop_id = $1
     ORDER BY created_at`,
    [shopId],
  );
const pull = async (till: Pick<Till, 'client'>) =>
  (await till.client.get('/v1/sync/pull?from=0')).body as PullResponse;

describe('เลขผู้เสียภาษีของร้านที่ไม่จด VAT', () => {
  it('ใส่ เปลี่ยน และเอาออก เพิ่มแถวเฉพาะเมื่อค่าเปลี่ยน และประวัติมีแค่เลข 4 ตัวท้าย', async () => {
    const { owner, shopId, ownerId } = await openShop();
    expect((await owner.get(url)).body).toMatchObject({ vatRegistered: false, taxId: null });
    const changes = ['1-2345-67890-12-1', first, second, null, null];
    for (const taxId of changes) expect((await owner.put(url, { taxId })).status).toBe(200);
    expect((await owner.get(url)).body).toMatchObject({ vatRegistered: false, taxId: null });
    expect(await rowsOf(shopId)).toEqual(
      [null, first, second, null].map((taxId) => ({ vat_registered: false, tax_id: taxId })),
    );
    const logs = await admin(
      `SELECT actor_staff_id, before, after FROM pos.audit_logs
       WHERE shop_id = $1 AND action = 'shop.update_tax_id' ORDER BY occurred_at`,
      [shopId],
    );
    expect(logs).toEqual(
      [
        [null, '0121'],
        ['0121', '0001'],
        ['0001', null],
      ].map(([before, after]) => ({
        actor_staff_id: ownerId,
        before: { tax_id_end: before },
        after: { tax_id_end: after },
      })),
    );
  });

  it('คนขาย เครื่อง และเจ้าของที่เข้าด้วย PIN แก้ไม่ได้ และไม่รับข้อมูลผิด', async () => {
    const { owner, registerId, shopId, ownerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    expect((await device.get(url)).body.code).toBe('owner_required');
    expect((await device.put(url, { taxId: first })).body.code).toBe('owner_required');
    await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
    expect((await device.get(url)).status).toBe(200);
    expect((await device.put(url, { taxId: first })).body.code).toBe('otp_required');
    const wrong = [{}, { taxId: '' }, { taxId: '1234567890122' }, { taxId: 1234567890121 }];
    for (const body of [...wrong, { taxId: first, vatRegistered: true }]) {
      expect((await owner.put(url, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(await rowsOf(shopId)).toHaveLength(1);
  });

  it('ร้านที่จด VAT ดูเลขได้แต่แก้ไม่ได้', async () => {
    const owner = new Client(server.app);
    await signIn(owner, newPhone());
    const vat = { registered: true, legalName: 'บริษัท สมมติ จำกัด', taxId: first, address: 'สมมติ' };
    const { body: shop } = await owner.post('/v1/shops', { ...newShop, vat });
    for (const taxId of [second, null]) {
      const reply = await owner.put(url, { taxId });
      expect([reply.status, reply.body.code]).toEqual([409, 'vat_registered']);
    }
    expect((await owner.get(url)).body).toMatchObject({ vatRegistered: true, taxId: first });
    expect(await rowsOf(shop.id)).toEqual([{ vat_registered: true, tax_id: first }]);
  });

  it('สองคำขอพร้อมกัน เลขที่ใช้คือของคำขอที่บันทึกทีหลัง และเครื่องเลือกแถวเดียวกัน', async () => {
    const till = await openTill();
    for (let round = 0; round < 5; round += 1) {
      const copies = [till.owner.copy(), till.owner.copy(), till.owner.copy()];
      const taxIds = [first, second, null];
      await Promise.all(copies.map((client, index) => client.put(url, { taxId: taxIds[index] })));
      // rev ออกขณะถือล็อกของร้าน จึงเรียงตามลำดับที่บันทึกจริง
      const [last] = await admin<{ tax_id: string | null }>(
        `SELECT tax_id FROM pos.shop_tax_profiles WHERE shop_id = $1 ORDER BY rev DESC LIMIT 1`,
        [till.shopId],
      );
      const { taxId } = (await till.owner.get(url)).body;
      expect(taxId).toBe(last?.tax_id);
      const { taxProfiles, shops } = await pull(till);
      const timeZone = shops[0]?.timezone ?? '';
      expect(findTaxProfile({ soldAt: new Date(), timeZone, taxProfiles }).taxId).toBe(taxId);
    }
  });

  it('แก้เลขพร้อมกับแก้พนักงาน ไม่รอกันเองจนล้ม', async () => {
    const { owner } = await openShop();
    const { body: person } = await owner.post('/v1/staff', { name: 'ฝน', pin: '4829' });
    for (let round = 0; round < 15; round += 1) {
      const replies = await Promise.all([
        owner.copy().put(url, { taxId: round % 2 ? first : second }),
        ...['ก', 'ข', 'ค'].map((name) =>
          owner.copy().patch(`/v1/staff/${person.id}`, { name: `${name}${round}` }),
        ),
      ]);
      expect(replies.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    }
  });

  it('แถวใหม่ใหม่กว่าแถวเดิมเสมอ แม้นาฬิกาเซิร์ฟเวอร์ถอยหลัง', async () => {
    const { owner, shopId } = await openShop();
    await admin(
      `UPDATE pos.shop_tax_profiles SET created_at = now() + interval '1 hour' WHERE shop_id = $1`,
      [shopId],
    );
    await owner.put(url, { taxId: first });
    expect((await owner.get(url)).body.taxId).toBe(first);
  });

  it('บิลที่อ้างแถวเดิมยังรับได้ ใบเดิมไม่มีเลข ส่วนบิลใหม่มีเลข', async () => {
    const till = await openTill();
    const held = sale(till);
    await till.owner.put(url, { taxId: first });
    const { taxProfiles, shops } = await pull(till);
    const timeZone = shops[0]?.timezone ?? '';
    const current = findTaxProfile({ soldAt: new Date(), timeZone, taxProfiles });
    const next = sale(till);
    next.payload.document = {
      ...next.payload.document,
      id: randomUUID(),
      taxProfileId: current.id,
    };
    for (const operation of [held, next]) {
      expect(await sendOne(till, operation)).toMatchObject({ status: 'applied' });
    }
    const printed = [held, next].map(({ payload: order }) => {
      const taxProfile = taxProfiles.find(({ id }) => id === order.document.taxProfileId);
      if (!taxProfile) throw new Error('ไม่พบแถวที่เอกสารอ้าง');
      const source: ReceiptSource = {
        order,
        document: { prefix: 'R01A', docNo: order.document.docNo },
        shopName: 'ร้านสมมติ',
        timeZone,
        taxProfile,
        registerCode: '01',
        staffName: null,
        isPractice: false,
      };
      return receiptText(composeReceipt(source)).filter((line) => line.includes('ผู้เสียภาษี'));
    });
    expect(printed).toEqual([[], [`เลขประจำตัวผู้เสียภาษี ${first}`]]);
  });
});
