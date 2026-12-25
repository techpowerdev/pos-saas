import { randomUUID } from 'node:crypto';
import {
  type BillInput,
  findTaxProfile,
  findVatRate,
  type PullResponse,
  type SalesReport,
  type ShopTaxProfile,
} from '@pos/core';
import { afterAll, describe, expect, it } from 'vitest';
import { Client, createHelpers, newPhone, newShop, ownerPin, startApp } from './account-client.ts';
import { ready, refunding, wholeBill } from './shift-operations.ts';
import { admin, bangkokDate, createTills, daysFromNow, sale, sendOne, type Till } from './till.ts';

const server = startApp();
const helpers = createHelpers(server);
const { openShop, enroll, signIn } = helpers;
const { openTill } = createTills(helpers);
afterAll(server.close);

const profileUrl = '/v1/shop/tax-profile';
const changeUrl = '/v1/shop/vat-change';
const cancelUrl = `${changeUrl}/cancel`;
const detailsUrl = '/v1/shop/vat-details';
const day = (ahead: number) => bangkokDate(daysFromNow(ahead));
const seller = { legalName: 'บริษัท สมมติ จำกัด', taxId: '1234567890121', address: '1 ถนนสมมติ' };
const otherId = '0000000000001';
const start = (ahead: number, change: Partial<typeof seller> = {}) => ({
  effectiveFrom: day(ahead),
  vat: { registered: true, ...seller, ...change },
});
const stop = (ahead: number) => ({ effectiveFrom: day(ahead), vat: { registered: false } });
const profileOf = async (owner: Client) => (await owner.get(profileUrl)).body as ShopTaxProfile;
const rowCount = async (shopId: string) =>
  (await admin('SELECT 1 FROM pos.shop_tax_profiles WHERE shop_id = $1', [shopId])).length;
const logsOf = (shopId: string) =>
  admin(
    `SELECT actor_staff_id, action, before, after FROM pos.audit_logs
     WHERE shop_id = $1 AND action IN ('shop.schedule_vat', 'shop.cancel_vat_change')
     ORDER BY id`,
    [shopId],
  );
/** เลื่อนข้อมูลภาษีไปอดีต เหมือนเวลาผ่านไปหลายวัน */
const passDays = (shopId: string, days: number) =>
  admin(
    `UPDATE pos.shop_tax_profiles SET effective_from = effective_from - $2::int,
       created_at = created_at - make_interval(days => $2) WHERE shop_id = $1`,
    [shopId, days],
  );
const pull = async (till: Pick<Till, 'client'>) =>
  (await till.client.get('/v1/sync/pull?from=0')).body as PullResponse;
/** สถานะที่เครื่องจะใช้ในวันนั้นถ้าไม่ได้ต่อเน็ตอีก */
const onDevice = ({ taxProfiles, shops, context }: PullResponse, soldAt: Date) => {
  const at = { soldAt, timeZone: shops[0]?.timezone ?? '', taxProfiles };
  return {
    profile: findTaxProfile(at),
    vatRateBp: findVatRate({ ...at, vatRates: context.vatRates }),
  };
};
const noon = (ahead: number) => new Date(`${day(ahead)}T12:00:00+07:00`);
const vatOn = async (till: Till, days: readonly number[]) => {
  const page = await pull(till);
  return days.map((ahead) => onDevice(page, noon(ahead)).profile.vatRegistered);
};

async function openVatShop() {
  const owner = new Client(server.app);
  await signIn(owner, newPhone());
  const { body } = await owner.post('/v1/shops', {
    ...newShop,
    vat: { registered: true, ...seller },
  });
  return { owner, shopId: body.id as string };
}

/** บิลที่เครื่องออกจากข้อมูลที่ถืออยู่ */
function saleWith(till: Till, held: PullResponse, soldAt: string, bill: Partial<BillInput> = {}) {
  const { profile, vatRateBp } = onDevice(held, new Date(soldAt));
  const operation = sale(till, { soldAt }, { vatRateBp, ...bill });
  operation.payload.document = {
    ...operation.payload.document,
    id: randomUUID(),
    taxProfileId: profile.id,
    issuedAt: soldAt,
  };
  return operation;
}

describe('ตั้งวันเริ่มหรือเลิกจด VAT', () => {
  it('ตั้ง แก้ และยกเลิก ได้ผลตามครั้งล่าสุด และเครื่องเห็นตรงกัน', async () => {
    const till = await openTill();
    const { owner, shopId, staffId } = till;
    expect(await profileOf(owner)).toEqual({
      ...{ vatRegistered: false, legalName: null, taxId: null, address: null, scheduled: null },
      ...{ firstDate: day(1), lastDate: day(365) },
    });

    const days = [0, 4, 5, 9, 10, 19, 20, 30];
    const from = (first: number) => days.map((ahead) => ahead >= first);
    for (const ahead of [10, 20, 5, 10]) {
      const reply = await owner.put(changeUrl, start(ahead));
      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({
        vatRegistered: false,
        scheduled: { effectiveFrom: day(ahead), vatRegistered: true, ...seller },
      });
      expect(await profileOf(owner)).toEqual(reply.body);
      expect(await vatOn(till, days), `เริ่มอีก ${ahead} วัน`).toEqual(from(ahead));
    }
    // แก้เฉพาะข้อมูล ต้องไม่มีวันไหนหลังจากนั้นที่ใช้ข้อมูลเก่า
    await owner.put(changeUrl, start(10, { address: 'ที่อยู่ใหม่' }));
    const page = await pull(till);
    for (const ahead of [10, 20, 30]) {
      expect(onDevice(page, noon(ahead)).profile.address).toBe('ที่อยู่ใหม่');
    }

    const rows = await rowCount(shopId);
    await owner.put(changeUrl, start(10, { address: 'ที่อยู่ใหม่' }));
    expect(await rowCount(shopId)).toBe(rows);

    for (let time = 0; time < 2; time += 1) {
      const reply = await owner.post(cancelUrl, { effectiveFrom: day(10) });
      expect(reply.status).toBe(200);
      expect(reply.body.scheduled).toBeNull();
    }
    expect(await vatOn(till, days)).toEqual(days.map(() => false));
    const details = (ahead: number) => ({
      vat_registered: true,
      effective_from: day(ahead),
      tax_id_end: '0121',
    });
    const entry = (action: string, before: object, after: object) => ({
      ...{ actor_staff_id: staffId, action, before, after },
    });
    expect(await logsOf(shopId)).toEqual([
      entry('shop.schedule_vat', {}, details(10)),
      entry('shop.schedule_vat', details(10), details(20)),
      entry('shop.schedule_vat', details(20), details(5)),
      entry('shop.schedule_vat', details(5), details(10)),
      entry('shop.schedule_vat', details(10), details(10)),
      entry('shop.cancel_vat_change', details(10), {}),
    ]);
  });

  it('เลื่อนวันแล้วเลื่อนกลับ เวลาที่บันทึกเป็นของครั้งล่าสุด แม้วันที่เคยเลือกผ่านไปแล้ว', async () => {
    const { owner, shopId } = await openTill();
    const savedAt = async (ahead: number) => {
      const { body } = await owner.put(changeUrl, start(ahead));
      return Date.parse(body.scheduled.savedAt);
    };
    const first = await savedAt(15);
    const moved = await savedAt(10);
    const back = await savedAt(15);
    expect(moved).toBeGreaterThan(first);
    expect(back).toBeGreaterThan(moved);

    await passDays(shopId, 12);
    const { scheduled } = await profileOf(owner);
    expect(scheduled).toMatchObject({ effectiveFrom: day(3) });
    expect(Date.parse(scheduled?.savedAt ?? '')).toBe(back - 12 * 86_400_000);
  });

  it('รับเฉพาะพรุ่งนี้ถึง 1 ปี และข้อมูลผู้เสียภาษีที่ครบ', async () => {
    const { owner, shopId } = await openShop();
    for (const ahead of [-1, 0, 366]) {
      const { status, body } = await owner.put(changeUrl, start(ahead));
      expect([status, body.code], `${ahead}`).toEqual([409, 'vat_date_out_of_range']);
    }
    const wrong = [
      {},
      { ...start(1), effectiveFrom: '2027-02-30' },
      { effectiveFrom: day(1), vat: { registered: true } },
      ...(['legalName', 'taxId', 'address'] as const).map((name) => start(1, { [name]: ' ' })),
      start(1, { taxId: '1234567890122' }),
      { ...stop(1), vat: { registered: false, taxId: otherId } },
      { ...start(1), shopId },
    ];
    for (const body of wrong) {
      expect((await owner.put(changeUrl, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await owner.post(cancelUrl, {})).status).toBe(400);
    expect(await rowCount(shopId)).toBe(1);
    for (const ahead of [365, 1]) {
      expect((await owner.put(changeUrl, start(ahead))).status).toBe(200);
    }
  });

  it('เฉพาะเจ้าของที่ยืนยันด้วย SMS และไม่กระทบร้านอื่น', async () => {
    const { owner, registerId, shopId, ownerId } = await openShop();
    const other = await openShop();
    const { device } = await enroll(owner, registerId);
    const refusals = async (client: Client) => [
      (await client.put(changeUrl, start(1))).body.code,
      (await client.post(cancelUrl, { effectiveFrom: day(1) })).body.code,
    ];
    expect(await refusals(device)).toEqual(['owner_required', 'owner_required']);
    await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
    expect(await refusals(device)).toEqual(['otp_required', 'otp_required']);
    expect(await rowCount(shopId)).toBe(1);
    await owner.put(changeUrl, start(1));
    await other.owner.post(cancelUrl, { effectiveFrom: day(1) });
    expect((await profileOf(owner)).scheduled).not.toBeNull();
    expect((await profileOf(other.owner)).scheduled).toBeNull();
  });

  it('แก้หรือเอาเลขออกระหว่างรอหรือหลังยกเลิก เลขเก่าไม่กลับมาเมื่อถึงวัน', async () => {
    const till = await openTill();
    const { owner, shopId } = till;
    await owner.put(profileUrl, { taxId: seller.taxId });
    await owner.put(changeUrl, start(5));
    await owner.put(changeUrl, start(10));
    await owner.put(profileUrl, { taxId: otherId });
    const taxIds = async () => {
      const page = await pull(till);
      return [0, 5, 10].map((ahead) => onDevice(page, noon(ahead)).profile.taxId);
    };
    expect(await taxIds()).toEqual([otherId, otherId, seller.taxId]);
    await owner.post(cancelUrl, { effectiveFrom: day(10) });
    expect(await taxIds()).toEqual([otherId, otherId, otherId]);
    await owner.put(profileUrl, { taxId: null });
    expect(await taxIds()).toEqual([null, null, null]);
    await passDays(shopId, 12);
    expect(await profileOf(owner)).toMatchObject({ vatRegistered: false, taxId: null });
  });

  it('ถึงวันแล้วเปลี่ยนเอง คำขอที่มาช้าไม่ย้อนสถานะ แล้วเลิกจดได้โดยเลขยังอยู่', async () => {
    const { owner, shopId } = await openShop();
    await owner.put(changeUrl, start(1));
    await passDays(shopId, 1);
    expect(await profileOf(owner)).toMatchObject({
      ...{ vatRegistered: true, ...seller, scheduled: null },
    });
    const late = [
      await owner.put(changeUrl, start(3)),
      await owner.post(cancelUrl, { effectiveFrom: day(0) }),
    ];
    expect(late.map(({ status, body }) => [status, body.code])).toEqual([
      [409, 'vat_change_started'],
      [409, 'vat_change_started'],
    ]);
    expect((await owner.put(changeUrl, stop(2))).body.scheduled).toMatchObject({
      ...{ vatRegistered: false, legalName: null, address: null, taxId: seller.taxId },
    });
    await passDays(shopId, 2);
    expect(await profileOf(owner)).toMatchObject({
      ...{ vatRegistered: false, taxId: seller.taxId, legalName: null, scheduled: null },
    });
  });

  it('หลายคำขอพร้อมกัน เหลือรายการเดียว และไม่รอกันเองกับงานอื่น', async () => {
    const till = await openTill();
    const { owner, shopId } = till;
    const { body: person } = await owner.post('/v1/staff', { name: 'ฝน', pin: '4829' });
    const days = [1, 2, 3, 4, 5];
    for (let round = 0; round < 8; round += 1) {
      const replies = await Promise.all([
        ...[2, 4, 3].map((ahead) => owner.copy().put(changeUrl, start(ahead))),
        owner.copy().put(profileUrl, { taxId: round % 2 ? otherId : null }),
        owner.copy().post(cancelUrl, { effectiveFrom: day(3) }),
        owner.copy().patch(`/v1/staff/${person.id}`, { name: `คน${round}` }),
      ]);
      expect(replies.map(({ status }) => status)).toEqual(replies.map(() => 200));
      const { scheduled } = await profileOf(owner);
      const first = scheduled
        ? days.findIndex((ahead) => day(ahead) === scheduled.effectiveFrom)
        : 9;
      expect(await vatOn(till, days)).toEqual(days.map((_, index) => index >= first));
      // รายการสุดท้ายในประวัติต้องเป็นผลที่ใช้จริง
      const last = (await logsOf(shopId)).at(-1) as { after: { effective_from?: string } };
      expect(last.after.effective_from ?? null).toBe(scheduled?.effectiveFrom ?? null);
    }
  });

  it('หน้าสินค้าเห็นช่อง VAT ตั้งแต่ตั้งวันเริ่มจด และหายเมื่อยกเลิก', async () => {
    const { owner } = await openShop();
    const seen = async () => (await owner.get('/v1/catalog')).body.vatRegistered;
    expect(await seen()).toBe(false);
    await owner.put(changeUrl, start(3));
    expect(await seen()).toBe(true);
    await owner.post(cancelUrl, { effectiveFrom: day(3) });
    expect(await seen()).toBe(false);
    const vatShop = await openVatShop();
    await vatShop.owner.put(changeUrl, stop(3));
    expect((await vatShop.owner.get('/v1/catalog')).body.vatRegistered).toBe(true);
  });
});

describe('บิลรอบวันเริ่มจด VAT', () => {
  const midnight = () => Date.parse(`${day(1)}T00:00:00+07:00`);
  const at = (offsetMs: number) => new Date(midnight() + offsetMs).toISOString();

  it('ก่อนและหลังเที่ยงคืนคิดคนละแบบ เซิร์ฟเวอร์รับทั้งคู่ ยอดที่จ่ายเท่ากัน', async () => {
    const till = await openTill();
    await till.owner.put(changeUrl, start(1));
    const held = await pull(till);
    const sales = [saleWith(till, held, at(-1)), saleWith(till, held, at(0))];
    for (const operation of sales) {
      expect(await sendOne(till, operation)).toMatchObject({ status: 'applied' });
    }
    const [before, after] = sales.map(({ payload }) => payload);
    expect([before?.vatRateBp, after?.vatRateBp]).toEqual([null, 700]);
    expect(after?.vatSatang).toBeGreaterThan(0);
    expect(after?.totalSatang).toBe(before?.totalSatang);
  });

  it('เครื่องที่ถือข้อมูลเก่า บิลก่อนวันเริ่มผ่าน บิลหลังวันเริ่มถูกกัก', async () => {
    const till = await openTill();
    const old = await pull(till);
    await till.owner.put(changeUrl, start(1));
    expect(await sendOne(till, saleWith(till, old, at(-1)))).toMatchObject({ status: 'applied' });
    expect(await sendOne(till, saleWith(till, old, at(0)))).toMatchObject({
      status: 'quarantined',
      errorCode: 'vat_rate_mismatch',
    });
  });

  it('คืนเงินบิลเก่าหลังเริ่มจด ใช้ VAT ของบิลเดิม และรายงานวันเก่าไม่เปลี่ยน', async () => {
    const till = await openTill();
    const old = sale(till);
    expect(await sendOne(till, old)).toMatchObject({ status: 'applied' });
    const report = async () =>
      (await till.owner.get('/v1/reports/sales?period=today')).body as SalesReport;
    const before = await report();
    await till.owner.put(changeUrl, start(1));
    expect(await report()).toEqual({ ...before, readAt: expect.any(String) });
    // ให้วันนี้เป็นวันแรกที่จด โดยบิลเก่าไม่เปลี่ยน
    await passDays(till.shopId, 1);
    const { profile } = onDevice(await pull(till), new Date());
    expect(profile.vatRegistered).toBe(true);
    await ready(till);
    const refund = refunding(till, old, wholeBill(old));
    refund.payload.document.taxProfileId = profile.id;
    expect(await sendOne(till, refund)).toMatchObject({ status: 'applied' });
    const [row] = await admin('SELECT vat_satang::int AS vat FROM pos.refunds WHERE shop_id = $1', [
      till.shopId,
    ]);
    expect(row).toEqual({ vat: 0 });
  });
});

describe('แก้ข้อมูลผู้เสียภาษีของร้านที่จด VAT', () => {
  const detailLogs = (shopId: string) =>
    admin(
      `SELECT actor_staff_id, before, after FROM pos.audit_logs
       WHERE shop_id = $1 AND action = 'shop.update_vat_details' ORDER BY id`,
      [shopId],
    );
  async function openVatTill() {
    const till = await openTill();
    await till.owner.put(changeUrl, start(1));
    await passDays(till.shopId, 1);
    return till;
  }

  it('แก้ทีละช่องหลายครั้งในวันเดียว ช่องอื่นไม่เปลี่ยน และประวัติมีเฉพาะช่องที่แก้', async () => {
    const till = await openVatTill();
    const { owner, shopId, staffId } = till;
    const expected = { ...seller };
    for (const change of [
      { address: '2 ถนนใหม่' },
      { legalName: ' ชื่อใหม่ ' },
      { taxId: '0-0000-00000-00-1' },
      { legalName: seller.legalName, address: seller.address },
    ]) {
      const reply = await owner.patch(detailsUrl, change);
      expect(reply.status).toBe(200);
      Object.assign(expected, change);
      expected.legalName = expected.legalName.trim();
      expected.taxId = expected.taxId.replaceAll('-', '');
      expect(reply.body).toMatchObject({ vatRegistered: true, scheduled: null, ...expected });
      expect(await profileOf(owner)).toEqual(reply.body);
      const { profile, vatRateBp } = onDevice(await pull(till), new Date());
      expect(profile).toMatchObject({ vatRegistered: true, ...expected });
      expect(vatRateBp).toBe(700);
    }
    const rows = await rowCount(shopId);
    expect((await owner.patch(detailsUrl, expected)).status).toBe(200);
    expect(await rowCount(shopId)).toBe(rows);
    const entry = (before: object, after: object) => ({ actor_staff_id: staffId, before, after });
    expect(await detailLogs(shopId)).toEqual([
      entry({ address_changed: true }, { address_changed: true }),
      entry({ legal_name: seller.legalName }, { legal_name: 'ชื่อใหม่' }),
      entry({ tax_id_end: '0121' }, { tax_id_end: '0001' }),
      entry(
        { legal_name: 'ชื่อใหม่', address_changed: true },
        { legal_name: seller.legalName, address_changed: true },
      ),
    ]);
  });

  it('ไม่รับข้อมูลที่ผิด และไม่รับเมื่อร้านไม่ได้จด VAT ในวันนั้น', async () => {
    const { owner, shopId } = await openVatShop();
    const wrong = [
      ...[{}, { legalName: '' }, { address: ' ' }, { taxId: '' }, { taxId: null }],
      ...[{ taxId: '1234567890122' }, { address: 'ก'.repeat(501) }, { legalName: 'ก'.repeat(201) }],
      ...[
        { address: 'ใหม่', vatRegistered: false },
        { address: 'ใหม่', shopId },
      ],
    ];
    for (const body of wrong) {
      expect((await owner.patch(detailsUrl, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(await rowCount(shopId)).toBe(1);

    const refused = async (client: Client) => {
      const { status, body } = await client.patch(detailsUrl, { address: 'ใหม่' });
      expect([status, body.code]).toEqual([409, 'vat_not_registered']);
    };
    const plain = await openShop();
    await refused(plain.owner);
    await plain.owner.put(changeUrl, start(2));
    await refused(plain.owner);
    await owner.put(changeUrl, stop(1));
    await passDays(shopId, 1);
    await refused(owner);
  });

  it('เฉพาะเจ้าของที่ยืนยันด้วย SMS และไม่กระทบร้านอื่น', async () => {
    const { owner, registerId, shopId, ownerId } = await openShop();
    const other = await openVatShop();
    await owner.put(changeUrl, start(1));
    await passDays(shopId, 1);
    const { device } = await enroll(owner, registerId);
    const attempt = async () => (await device.patch(detailsUrl, { address: 'ใหม่' })).body.code;
    expect(await attempt()).toBe('owner_required');
    await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
    expect(await attempt()).toBe('otp_required');
    expect(await profileOf(owner)).toMatchObject(seller);
    await owner.patch(detailsUrl, { address: 'ใหม่' });
    expect(await profileOf(other.owner)).toMatchObject(seller);
  });

  it('วันเลิกจดที่ตั้งไว้ยังอยู่และได้เลขใหม่ วันที่ยกเลิกแล้วไม่พาข้อมูลเก่ากลับมา', async () => {
    const till = await openVatTill();
    const { owner, shopId } = till;
    await owner.put(changeUrl, stop(3));
    await owner.put(changeUrl, stop(8));
    const { body } = await owner.patch(detailsUrl, { taxId: otherId, address: 'ใหม่' });
    expect(body.scheduled).toMatchObject({
      ...{ effectiveFrom: day(8), vatRegistered: false, taxId: otherId },
      ...{ legalName: null, address: null },
    });
    const seen = async () => {
      const page = await pull(till);
      return [0, 3, 8].map((ahead) => {
        const { vatRegistered, taxId, address } = onDevice(page, noon(ahead)).profile;
        return [vatRegistered, taxId, address];
      });
    };
    const now = [true, otherId, 'ใหม่'];
    expect(await seen()).toEqual([now, now, [false, otherId, null]]);
    await owner.post(cancelUrl, { effectiveFrom: day(8) });
    expect(await seen()).toEqual([now, now, now]);
    await passDays(shopId, 10);
    expect(await profileOf(owner)).toMatchObject({ vatRegistered: true, address: 'ใหม่' });
  });

  it('สองเครื่องแก้คนละช่องพร้อมกัน ได้ครบทั้งสองช่อง และไม่รอกันเองกับงานอื่น', async () => {
    const till = await openVatTill();
    const { owner, shopId } = till;
    const { body: person } = await owner.post('/v1/staff', { name: 'ฝน', pin: '4829' });
    for (let round = 0; round < 6; round += 1) {
      const change = { legalName: `ชื่อ ${round}`, address: `ที่อยู่ ${round}` };
      const replies = await Promise.all([
        owner.copy().patch(detailsUrl, { legalName: change.legalName }),
        owner.copy().patch(detailsUrl, { address: change.address }),
        owner.copy().put(changeUrl, stop(round + 1)),
        owner.copy().patch(`/v1/staff/${person.id}`, { name: `คน${round}` }),
      ]);
      expect(replies.map(({ status }) => status)).toEqual(replies.map(() => 200));
      expect(await profileOf(owner)).toMatchObject(change);
      expect(onDevice(await pull(till), new Date()).profile).toMatchObject(change);
    }
    expect(await detailLogs(shopId)).toHaveLength(12);
  });

  it('บิลเก่าอ้างข้อมูลเดิม เครื่องที่ถือข้อมูลเดิมไม่ถูกกัก และรายงานไม่เปลี่ยน', async () => {
    const till = await openVatTill();
    const at = new Date().toISOString();
    const held = await pull(till);
    const old = saleWith(till, held, at);
    expect(await sendOne(till, old)).toMatchObject({ status: 'applied' });
    const report = async () =>
      (await till.owner.get('/v1/reports/sales?period=today')).body as SalesReport;
    const before = await report();
    await till.owner.patch(detailsUrl, { address: 'ใหม่' });
    expect(await report()).toEqual({ ...before, readAt: expect.any(String) });

    const late = saleWith(till, held, at);
    const page = await pull(till);
    const fresh = saleWith(till, page, at);
    for (const operation of [late, fresh]) {
      expect(await sendOne(till, operation)).toMatchObject({ status: 'applied' });
    }
    expect(fresh.payload.vatRateBp).toBe(700);
    await ready(till);
    const refund = refunding(till, old, wholeBill(old));
    refund.payload.document.taxProfileId = onDevice(page, new Date()).profile.id;
    expect(await sendOne(till, refund)).toMatchObject({ status: 'applied' });

    const addressOf = async (id: string) => {
      const [row] = await admin<{ address: string }>(
        `SELECT t.address FROM pos.documents d
         JOIN pos.shop_tax_profiles t ON t.shop_id = d.shop_id AND t.id = d.tax_profile_id
         WHERE d.shop_id = $1 AND d.id = $2`,
        [till.shopId, id],
      );
      return row?.address;
    };
    const documents = [old, late, fresh, refund].map(({ payload }) => payload.document.id);
    expect(await Promise.all(documents.map(addressOf))).toEqual([
      ...[seller.address, seller.address, 'ใหม่', 'ใหม่'],
    ]);
  });
});
