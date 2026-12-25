import { randomUUID } from 'node:crypto';
import {
  addDays,
  membershipSchema,
  type OperatorShopDetail,
  operatorMembershipsSchema,
  operatorShopDetailSchema,
} from '@pos/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBillingDatabase } from '../../apps/api/src/platform/index.ts';
import {
  Client,
  createHelpers,
  membershipOffer,
  newPhone,
  newShop,
  startApp,
  trialDays,
} from './account-client.ts';
import { databaseUrl, queryAs } from './database.ts';
import { admin, bangkokDate, count, createTills, now, sale, sendOne } from './till.ts';

const server = startApp();
const helpers = createHelpers(server);
const { openShop, signIn, enroll } = helpers;
const { openTill } = createTills(helpers);
afterAll(server.close);

const { month } = membershipOffer.amounts;
const today = () => bangkokDate(now());
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const newNotice = (overrides: object = {}) => ({
  id: randomUUID(),
  plan: 'month',
  amountSatang: month,
  payerName: 'ผู้โอนสมมติ',
  transferredAt: now(),
  ...overrides,
});
const notify = (owner: Client, notice: object) => owner.post('/v1/shop/membership/notices', notice);
const readMembership = async (owner: Client) =>
  membershipSchema.parse((await owner.get('/v1/shop/membership')).body);

const setPaidUntil = (shopId: string, paidUntil: string) =>
  admin('UPDATE pos.entitlements SET paid_until = $2 WHERE shop_id = $1', [shopId, paidUntil]);
const paidUntil = async (shopId: string) => {
  const [row] = await admin<{ date: string }>(
    'SELECT paid_until::text AS date FROM pos.entitlements WHERE shop_id = $1',
    [shopId],
  );
  return row?.date;
};

const operatorPhone = newPhone();
const operatorAccount = `+66${operatorPhone.slice(1)}`;
let operator: Client;
beforeAll(async () => {
  server.operatorPhones.push(operatorAccount);
  operator = new Client(server.app);
  await signIn(operator, operatorPhone);
});
/** ทีมงานเปิดจากหลายเครื่องพร้อมกันได้ */
const act = (shopId: string, path: string, payload: object = {}, client = operator) =>
  client.copy().post(`/v1/operator/shops/${shopId}/${path}`, payload);
const detailOf = (body: unknown): OperatorShopDetail => operatorShopDetailSchema.parse(body);

describe('ช่วงทดลองใช้', () => {
  it('ร้านใหม่ได้ช่วงทดลอง และเครื่องขายรู้วันหมดอายุ', async () => {
    const till = await openTill();
    const expected = addDays(today(), trialDays);
    expect((await readMembership(till.owner)).entitlement).toEqual({
      plan: 'trial',
      paidUntil: expected,
      graceDays: 7,
      status: 'active',
      daysLeft: trialDays,
      lastSaleDate: addDays(expected, 7),
    });
    expect((await till.client.get('/v1/sync/pull?from=0')).body.context.entitlement).toEqual({
      plan: 'trial',
      paidUntil: expected,
      graceDays: 7,
    });
  });

  it('บันทึกช่วงทดลองไม่สำเร็จ เจ้าของยังเข้าร้านไม่ได้ และสมัครต่อได้ช่วงทดลองครั้งเดียว', async () => {
    let failures = 0;
    const flaky = startApp({
      billing: {
        ...server.billing,
        withBilling: (work) =>
          failures++ === 0 ? Promise.reject(new Error('ล่ม')) : server.billing.withBilling(work),
      },
    });
    const owner = new Client(flaky.app);
    await createHelpers(flaky).signIn(owner, newPhone());
    expect((await owner.post('/v1/shops', newShop)).status).toBe(500);
    expect((await owner.get('/v1/me')).body.owner.shop).toBeNull();
    const { status, body } = await owner.post('/v1/shops', newShop);
    expect(status).toBe(201);
    expect(await count('entitlements', body.id)).toBe(1);
    await flaky.close();
  });
});

describe('แจ้งโอน', () => {
  it('แจ้งแล้ววันหมดอายุไม่เปลี่ยน และแจ้งซ้ำพร้อมกันได้รายการเดียว', async () => {
    const { owner, shopId } = await openShop();
    const before = await paidUntil(shopId);
    const notice = newNotice();
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => notify(owner.copy(), notice)),
    );
    expect(replies.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
    expect(await count('subscription_notices', shopId)).toBe(1);
    expect((await readMembership(owner)).notice).toMatchObject({
      id: notice.id,
      status: 'pending',
    });
    expect(await paidUntil(shopId)).toBe(before);

    expect((await notify(owner, newNotice())).body.code).toBe('notice_pending');
    const cancelled = await owner.post(`/v1/shop/membership/notices/${notice.id}/cancel`);
    expect(cancelled.body.notice).toBeNull();
    expect((await notify(owner, newNotice())).status).toBe(200);
  });

  it('แจ้งได้วันละ 20 ครั้ง แต่ส่งรายการเดิมซ้ำสำเร็จเสมอ', async () => {
    const { owner } = await openShop();
    const notice = newNotice();
    await notify(owner, notice);
    for (let turn = 0; turn < 19; turn += 1) await notify(owner, newNotice());
    expect((await notify(owner, newNotice())).body.code).toBe('notice_limit');
    expect((await notify(owner, notice)).status).toBe(200);
  });

  it('ไม่รับยอดที่ไม่ตรงราคา เวลาในอนาคต หรือเมื่อยังไม่เปิดรับจ่าย', async () => {
    const { owner } = await openShop();
    expect((await notify(owner, newNotice({ amountSatang: 1 }))).body.code).toBe('price_changed');
    expect((await notify(owner, newNotice({ transferredAt: daysAgo(-1) }))).status).toBe(400);
    expect((await notify(owner, newNotice({ transferredAt: daysAgo(90) }))).status).toBe(400);

    const closed = startApp({ membershipOffer: null });
    const other = await createHelpers(closed).openShop();
    expect((await readMembership(other.owner)).offer).toBeNull();
    expect((await notify(other.owner, newNotice())).body.code).toBe('price_changed');
    await closed.close();
  });

  it('จอบอกวันหมดอายุใหม่ก่อนจ่าย ตรงกับที่ได้จริงหลังยืนยัน', async () => {
    const { owner, shopId } = await openShop();
    const { offer } = await readMembership(owner);
    const shown = offer?.plans.find(({ plan }) => plan === 'year');
    const notice = newNotice({ plan: 'year', amountSatang: shown?.amountSatang });
    await notify(owner, notice);
    const { body } = await act(shopId, `notices/${notice.id}/confirm`);
    expect(detailOf(body).entitlement?.paidUntil).toBe(shown?.paidUntil);
  });
});

describe('ทีมงาน', () => {
  it('ยืนยันพร้อมกันห้าครั้งต่ออายุครั้งเดียว และเจ้าของเห็นการจ่าย', async () => {
    const { owner, shopId } = await openShop();
    const notice = newNotice();
    await notify(owner, notice);
    const list = operatorMembershipsSchema.parse(
      (await operator.get('/v1/operator/memberships')).body,
    );
    const listed = list.notices.find(({ id }) => id === notice.id);
    expect(listed).toMatchObject({ payerName: notice.payerName, shop: { id: shopId } });

    const replies = await Promise.all(
      Array.from({ length: 5 }, () => act(shopId, `notices/${notice.id}/confirm`)),
    );
    expect(replies.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
    expect(await count('subscription_payments', shopId)).toBe(1);
    expect(await paidUntil(shopId)).toBe(listed?.paidUntilIfConfirmed);

    const membership = await readMembership(owner);
    expect(membership.notice).toBeNull();
    expect(membership.payments).toMatchObject([{ id: notice.id, amountSatang: month }]);
    const text = JSON.stringify((await owner.get('/v1/shop/membership')).body);
    expect(text, 'ร้านไม่เห็นเบอร์ทีมงาน').not.toContain(operatorPhone.slice(1));
    const [row] = await admin('SELECT recorded_by FROM pos.subscription_payments WHERE id = $1', [
      notice.id,
    ]);
    expect(row).toEqual({ recorded_by: operatorAccount });
  });

  it('ร้านที่หยุดขายแล้วเริ่มนับจากวันที่โอน ส่วนช่วงผ่อนผันนับต่อจากวันเดิม', async () => {
    const { owner, shopId } = await openShop();
    const pay = async () => {
      const notice = newNotice();
      await notify(owner, notice);
      await act(shopId, `notices/${notice.id}/confirm`);
      const { payments } = await readMembership(owner);
      return payments[0]?.periodFrom;
    };
    await setPaidUntil(shopId, addDays(today(), -7));
    expect(await pay()).toBe(addDays(today(), -6));
    await setPaidUntil(shopId, addDays(today(), -8));
    expect(await pay()).toBe(today());
  });

  it('ไม่พบเงิน ร้านเห็นเหตุผล วันหมดอายุเท่าเดิม และแจ้งใหม่ได้', async () => {
    const { owner, shopId } = await openShop();
    const before = await paidUntil(shopId);
    const notice = newNotice();
    await notify(owner, notice);
    const reason = 'ยังไม่มีเงินเข้าจากชื่อนี้';
    expect((await act(shopId, `notices/${notice.id}/reject`, {})).status).toBe(400);
    expect((await act(shopId, `notices/${notice.id}/reject`, { reason })).status).toBe(200);
    expect((await readMembership(owner)).notice).toMatchObject({
      status: 'rejected',
      rejectReason: reason,
    });
    expect((await act(shopId, `notices/${notice.id}/confirm`)).body.code).toBe('notice_closed');
    expect(await paidUntil(shopId)).toBe(before);

    const free = { id: randomUUID(), method: 'free', days: 3, note: 'ชดเชย' };
    await act(shopId, 'payments', free);
    expect((await readMembership(owner)).notice?.status, 'วันฟรีไม่ใช่เงินที่หา').toBe('rejected');
    const cash = {
      id: randomUUID(),
      method: 'cash',
      plan: 'month',
      amountSatang: month,
      paidAt: now(),
      note: 'พบเงินทีหลัง',
    };
    await act(shopId, 'payments', cash);
    expect((await readMembership(owner)).notice, 'บันทึกเองแล้วไม่เตือนอีก').toBeNull();
    await act(shopId, `payments/${cash.id}/void`, { reason: 'ทดสอบ' });
    expect((await readMembership(owner)).notice?.status).toBe('rejected');
    expect((await notify(owner, newNotice())).status).toBe(200);
  });

  it('ร้านยกเลิกชนกับการยืนยัน สำเร็จฝั่งเดียวเสมอ', async () => {
    for (let round = 0; round < 10; round += 1) {
      const { owner, shopId } = await openShop();
      const before = await paidUntil(shopId);
      const notice = newNotice();
      await notify(owner, notice);
      const [cancelled, confirmed] = await Promise.all([
        owner.post(`/v1/shop/membership/notices/${notice.id}/cancel`),
        act(shopId, `notices/${notice.id}/confirm`),
      ]);
      expect([cancelled.status, confirmed.status].sort()).toEqual([200, 409]);
      expect((await paidUntil(shopId)) !== before).toBe(confirmed.status === 200);
    }
  });

  it('บันทึกเองและเพิ่มวันฟรีได้ ส่งซ้ำไม่ต่ออายุซ้ำ', async () => {
    const { shopId } = await openShop();
    const start = addDays(today(), trialDays);
    const free = { id: randomUUID(), method: 'free', days: 3, note: 'ชดเชยระบบล่ม' };
    await act(shopId, 'payments', free);
    await act(shopId, 'payments', free);
    expect(await paidUntil(shopId)).toBe(addDays(start, 3));

    const cash = {
      method: 'cash',
      plan: 'month',
      amountSatang: 5000,
      paidAt: now(),
      note: 'จ่ายที่ร้าน',
    };
    const { body } = await act(shopId, 'payments', { id: randomUUID(), ...cash });
    expect(detailOf(body).payments).toMatchObject([
      { method: 'cash', amountSatang: 5000, periodFrom: addDays(start, 4) },
      { method: 'free', amountSatang: 0, note: free.note },
    ]);
    for (const wrong of [
      { ...free, note: '' },
      { ...cash, note: '' },
      { ...cash, paidAt: daysAgo(90) },
    ]) {
      const { status } = await act(shopId, 'payments', { ...wrong, id: randomUUID() });
      expect(status).toBe(400);
    }
  });

  it('ยกเลิกได้จากรายการล่าสุดย้อนไปทีละรายการ และวันหมดอายุกลับเป็นค่าเดิม', async () => {
    const { owner, shopId } = await openShop();
    const trialEnd = await paidUntil(shopId);
    const [first, second] = [randomUUID(), randomUUID()];
    const free = { method: 'free', days: 3, note: 'ทดสอบ' };
    await act(shopId, 'payments', { id: first, ...free });
    await act(shopId, 'payments', { id: second, ...free });
    const reason = 'กดผิดร้าน';
    expect((await act(shopId, `payments/${first}/void`, { reason })).body.code).toBe('not_latest');
    await act(shopId, `payments/${second}/void`, { reason });
    await act(shopId, `payments/${second}/void`, { reason });
    expect(await paidUntil(shopId)).toBe(addDays(trialEnd ?? '', 3));
    const { body } = await act(shopId, `payments/${first}/void`, { reason });
    expect(detailOf(body).entitlement).toMatchObject({ plan: 'trial', paidUntil: trialEnd });
    expect(detailOf(body).payments.map((payment) => payment.voidReason)).toEqual([reason, reason]);
    const { payments } = await readMembership(owner);
    expect(
      payments.map(({ voidReason }) => voidReason),
      'ร้านเห็นว่าทำไมวันถอย',
    ).toEqual([reason, reason]);
  });

  it('ยืนยันแล้วไม่ได้ต่ออายุต้องไม่ตอบว่าสำเร็จ', async () => {
    const { owner, shopId } = await openShop();
    const paid = newNotice();
    await notify(owner, paid);
    await act(shopId, `notices/${paid.id}/confirm`);
    await act(shopId, `payments/${paid.id}/void`, { reason: 'ทดสอบ' });
    expect((await act(shopId, `notices/${paid.id}/confirm`)).body.code).toBe('payment_voided');

    const id = randomUUID();
    await act(shopId, 'payments', { id, method: 'free', days: 3, note: 'ทดสอบ' });
    const before = await paidUntil(shopId);
    await notify(owner, newNotice({ id }));
    expect((await act(shopId, `notices/${id}/confirm`)).body.code).toBe('payment_exists');
    expect(await paidUntil(shopId)).toBe(before);
    expect((await readMembership(owner)).notice?.status).toBe('pending');
    expect((await act(shopId, `notices/${id}/reject`, { reason: 'รหัสซ้ำ' })).status).toBe(200);
  });

  it('ร้านที่ยังไม่เริ่มนับ ยกเลิกการจ่ายแรกแล้วกลับไปไม่เริ่มนับ', async () => {
    const { owner, shopId } = await openShop();
    await admin('DELETE FROM pos.entitlements WHERE shop_id = $1', [shopId]);
    expect((await readMembership(owner)).entitlement).toBeNull();
    const id = randomUUID();
    await act(shopId, 'payments', { id, method: 'free', days: 3, note: 'ทดสอบ' });
    expect(await paidUntil(shopId)).toBe(addDays(today(), 2));
    await act(shopId, `payments/${id}/void`, { reason: 'ทดสอบ' });
    expect((await readMembership(owner)).entitlement).toBeNull();
  });

  it('รหัสการแจ้งซ้ำกันข้ามร้าน ยืนยันแล้วมีผลเฉพาะร้านที่ระบุ', async () => {
    const [mine, other] = [await openShop(), await openShop()];
    const notice = newNotice();
    await notify(mine.owner, notice);
    await notify(other.owner, notice);
    await act(mine.shopId, `notices/${notice.id}/confirm`);
    expect(await count('subscription_payments', mine.shopId)).toBe(1);
    expect(await count('subscription_payments', other.shopId)).toBe(0);
    expect((await readMembership(other.owner)).notice?.status).toBe('pending');
  });

  it('รายการแรกมีร้านที่ใกล้หมด และค้นชื่อร้านได้โดยเครื่องหมายพิเศษไม่มีความหมาย', async () => {
    const [ending, fresh] = [await openShop(), await openShop()];
    const name = `100% _${randomUUID()}`;
    await admin('UPDATE pos.shops SET name = $2 WHERE id = $1', [fresh.shopId, name]);
    await setPaidUntil(ending.shopId, addDays(today(), 7));
    const search = async (text = '') => {
      const { body } = await operator.get(
        `/v1/operator/memberships?search=${encodeURIComponent(text)}`,
      );
      return operatorMembershipsSchema.parse(body).shops.map(({ id }) => id);
    };
    const listed = await search();
    expect(listed).toContain(ending.shopId);
    expect(listed).not.toContain(fresh.shopId);
    expect(await search(name.toUpperCase())).toEqual([fresh.shopId]);
    expect(await search('%_%')).toEqual([]);
    expect(await search(`${name}\0`)).toEqual([fresh.shopId]);
  });

  it('ยืนยันเบอร์ไว้นานกว่า 12 ชั่วโมงต้องยืนยันใหม่ และเบอร์ที่ถูกเอาออกใช้ต่อไม่ได้', async () => {
    const phone = newPhone();
    const account = `+66${phone.slice(1)}`;
    const client = new Client(server.app);
    await signIn(client, phone);
    const visitor = await new Client(server.app).get('/v1/operator/memberships');
    expect(visitor.body.code, 'ให้เข้าใช้ใหม่').toBe('owner_required');
    const code = async () => (await client.get('/v1/operator/memberships')).body.code;
    const isOperator = async () => (await client.get('/v1/me')).body.owner.operator;
    expect(await isOperator()).toBe(false);
    expect(await code()).toBe('operator_required');
    server.operatorPhones.push(account);
    expect(await code()).toBeUndefined();
    await admin(
      `UPDATE auth.sessions SET created_at = now() - interval '13 hours'
       WHERE account_id = (SELECT id FROM auth.accounts WHERE phone_e164 = $1)`,
      [account],
    );
    expect(await code()).toBe('otp_required');
    expect(await isOperator(), 'แอปเปิดหน้าทีมงานแล้วขอรหัส').toBe(true);
    server.operatorPhones.splice(server.operatorPhones.indexOf(account), 1);
    expect(await code()).toBe('operator_required');
  });

  it('เบอร์ทีมงานที่เข้าใช้บนเครื่องขายไม่ได้งานของทีมงาน', async () => {
    const { owner, registerId, phone } = await openShop();
    server.operatorPhones.push(`+66${phone.slice(1)}`);
    const { device } = await enroll(owner, registerId);
    await signIn(device, phone);
    expect((await device.get('/v1/shop/membership')).status).toBe(200);
    expect((await device.get('/v1/operator/memberships')).body.code).toBe('operator_required');
  });
});

it('หมดช่วงผ่อนผันแล้วเซิร์ฟเวอร์ยังรับบิล และร้านยังดูข้อมูลได้', async () => {
  const till = await openTill();
  await setPaidUntil(till.shopId, addDays(today(), -30));
  expect((await readMembership(till.owner)).entitlement?.status).toBe('blocked');
  expect(await sendOne(till, sale(till))).toMatchObject({ status: 'applied' });
  expect((await till.owner.get('/v1/catalog')).status).toBe(200);
});

describe('สิทธิ์ในฐานข้อมูล', () => {
  it('ร้านใส่ผลการตรวจเองไม่ได้ และยกเลิกรายการที่ตรวจแล้วไม่ได้', async () => {
    const { owner, shopId } = await openShop();
    const notice = newNotice();
    await notify(owner, notice);
    const run = (sql: string) => server.database.withShop(shopId, (tx) => tx.query(sql));
    await expect(
      run(`UPDATE pos.subscription_notices SET confirmed_at = now(), reviewed_by = 'x'`),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      run(`INSERT INTO pos.subscription_notices
             (shop_id, id, plan, amount_satang, payer_name, transferred_at, created_by, confirmed_at)
           SELECT shop_id, uuidv7(), plan, 1, 'x', now(), created_by, now()
           FROM pos.subscription_notices`),
    ).rejects.toMatchObject({ code: '42501' });
    await act(shopId, `notices/${notice.id}/confirm`);
    await expect(
      run('UPDATE pos.subscription_notices SET cancelled_at = now()'),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('บทบาทค่าสมาชิกแก้ยอดหรือช่วงเวลาที่บันทึกแล้วไม่ได้ และไม่เห็นข้อมูลอื่นของร้าน', async () => {
    const run = (sql: string) => queryAs('pos_billing', 'pos', sql);
    for (const sql of [
      'UPDATE pos.subscription_payments SET amount_satang = 1',
      'UPDATE pos.subscription_payments SET period_to = now()',
      'DELETE FROM pos.subscription_payments',
      'UPDATE pos.subscription_notices SET amount_satang = 1',
      'UPDATE pos.shops SET name = name',
      'SELECT 1 FROM pos.orders',
      'SELECT 1 FROM pos.staff',
      'SELECT 1 FROM auth.accounts',
    ]) {
      await expect(run(sql), sql).rejects.toMatchObject({ code: '42501' });
    }
  });

  it.each(['pos', 'pos_owner', 'pos_app', 'pos_auth'] as const)(
    'รับเฉพาะ pos_billing ไม่รับ %s',
    async (role) => {
      const database = createBillingDatabase(databaseUrl(role), () => {});
      await expect(database.ping()).rejects.toThrow('pos_billing');
      await database.close();
    },
  );
});
