import { randomUUID } from 'node:crypto';
import { ownerPhoneSchema, signInResultSchema } from '@pos/core';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase } from '../../apps/api/src/platform/index.ts';
import { Client, createHelpers, newPhone, newShop, ownerPin, startApp } from './account-client.ts';
import { databaseUrl, queryAs } from './database.ts';

const server = startApp();
const { app, sms } = server;
const { lastCode, signIn, openShop, enroll } = createHelpers(server);
afterAll(server.close);

const admin = <Row extends object>(sql: string, values: unknown[] = []) =>
  queryAs<Row & Record<string, unknown>>('pos', 'pos', sql, values);
const e164 = (phone: string) => `+66${phone.slice(1)}`;
const wrongCode = (code: string) => (code === '000000' ? '111111' : '000000');
/** ข้ามเวลารอระหว่างรหัส แต่ไม่แตะเพดานอื่น */
const skipCooldown = () =>
  admin(`DELETE FROM auth.rate_limits WHERE expires_at <= now() + interval '1 minute'`);
beforeEach(skipCooldown);

type Codes = { currentChallengeId: string; challengeId: string; code: string };

/** ยืนยันเบอร์เดิมแล้วส่งรหัสไปเบอร์ใหม่ */
async function prepare(owner: Client, to: string): Promise<Codes> {
  await skipCooldown();
  const current = await owner.post('/v1/owner-phone/current-code');
  expect(current.status).toBe(200);
  const currentChallengeId = current.body.challengeId;
  const added = await owner.post('/v1/owner-phone/new-code', {
    challengeId: currentChallengeId,
    code: lastCode(),
    phone: to,
  });
  expect(added.body).toHaveProperty('challengeId');
  return { currentChallengeId, challengeId: added.body.challengeId, code: lastCode() };
}
const change = async (owner: Client, to: string) =>
  owner.post('/v1/owner-phone/change', await prepare(owner, to));

/** ขอรหัสเข้าใช้แล้วยังไม่ส่ง */
async function signInCode(phone: string, client = new Client(app)) {
  await skipCooldown();
  const { body } = await client.post('/v1/auth/otp', { phone });
  return { client, codes: { challengeId: body.challengeId as string, code: lastCode() } };
}
const signInAgain = async (phone: string) => {
  await skipCooldown();
  const client = new Client(app);
  return { client, reply: await signIn(client, phone) };
};
const restore = async (phone: string) => {
  const { client, codes } = await signInCode(phone);
  return { client, reply: await client.post('/v1/auth/phone-restore', codes) };
};
const shopOf = async (client: Client) => (await client.get('/v1/me')).body.owner?.shop?.id ?? null;
const phoneOf = async (shopId: string) =>
  (
    await admin<{ phone: string }>(
      `SELECT a.phone_e164 AS phone FROM auth.accounts a
       JOIN auth.memberships m ON m.account_id = a.id WHERE m.shop_id = $1`,
      [shopId],
    )
  )[0]?.phone;
const endWindow = (phone: string) =>
  admin(
    `UPDATE auth.phone_changes SET changed_at = now() - interval '7 days', restorable_until = now()
     WHERE old_phone_e164 = $1`,
    [e164(phone)],
  );

describe('เปลี่ยนเบอร์', () => {
  it('เข้าใช้ด้วยเบอร์ใหม่ได้ร้านเดิม และทุกอย่างในร้านอยู่ครบ', async () => {
    const { owner, phone, shopId, registerId, ownerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    const snapshot = () =>
      Promise.all(
        ['shops t WHERE id', 'staff t WHERE shop_id', 'devices t WHERE shop_id'].map((rows) =>
          admin(`SELECT to_jsonb(t) - 'last_seen_at' AS row FROM pos.${rows} = $1`, [shopId]),
        ),
      );
    const before = await snapshot();
    const to = newPhone();
    const reply = await change(owner, to);
    expect(reply.status).toBe(200);
    const status = ownerPhoneSchema.parse(reply.body);
    expect(status.phoneEnd).toBe(to.slice(-4));
    const days = Date.parse(status.changeableAt ?? '') - Date.parse(status.changedAt ?? '');
    expect(days).toBe(7 * 86_400_000);
    expect((await owner.get('/v1/owner-phone')).body).toEqual(reply.body);
    expect(await snapshot()).toEqual(before);

    const { client, reply: signedIn } = await signInAgain(to);
    expect(signedIn.body).toEqual({ status: 'ok' });
    expect(await shopOf(client)).toBe(shopId);
    expect((await device.get('/v1/device')).status, 'เครื่องขายใช้ต่อได้').toBe(200);
    const pin = await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
    expect(pin.status).toBe(200);
    expect(phone).not.toBe(to);
  });

  it('จบ session อื่นของเจ้าของทุกเครื่อง แต่เครื่องที่ทำรายการใช้ต่อได้', async () => {
    const { owner, phone, registerId, ownerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
    const { client: tablet } = await signInAgain(phone);
    expect((await tablet.get('/v1/staff')).status).toBe(200);
    expect((await change(owner, newPhone())).status).toBe(200);
    expect((await tablet.get('/v1/staff')).status).toBe(401);
    expect((await device.get('/v1/staff')).status).toBe(401);
    expect((await owner.get('/v1/staff')).status).toBe(200);
  });

  it('เจ้าของที่เข้าด้วย PIN บนเครื่องขายเปลี่ยนได้เมื่อรับรหัสที่เบอร์เดิมได้', async () => {
    const { owner, shopId, registerId, ownerId } = await openShop();
    const { device, deviceId } = await enroll(owner, registerId);
    await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
    const to = newPhone();
    expect((await change(device, to)).status).toBe(200);
    expect(await phoneOf(shopId)).toBe(e164(to));
    expect(device.cookies.has('known')).toBe(false);
    const rows = await admin(
      `SELECT device_id FROM pos.audit_logs WHERE shop_id = $1 AND action = 'owner.change_phone'`,
      [shopId],
    );
    expect(rows).toEqual([{ device_id: deviceId }]);
  });

  it('รหัสไปที่เบอร์ของบัญชีเสมอ และข้อความต่างจากรหัสเข้าใช้', async () => {
    const { owner, phone } = await openShop();
    const signInText = sms.at(-1)?.text;
    await skipCooldown();
    await owner.post('/v1/owner-phone/current-code', { phone: newPhone() });
    expect(sms.at(-1)?.phone).toBe(e164(phone));
    expect(sms.at(-1)?.text).toContain('เปลี่ยนเบอร์');
    expect(signInText).not.toContain('เปลี่ยนเบอร์');
  });

  it('ขาดรหัสใดรหัสหนึ่ง หรือใช้รหัสผิดเรื่อง เปลี่ยนไม่ได้', async () => {
    const { owner, phone, shopId } = await openShop();
    const to = newPhone();
    const codes = await prepare(owner, to);
    const attempt = async (body: Partial<Codes>, client = owner) =>
      (await client.post('/v1/owner-phone/change', { ...codes, ...body })).body.code;

    expect(await attempt({ code: wrongCode(codes.code) })).toBe('otp_wrong');
    expect(await attempt({ currentChallengeId: randomUUID() })).toBe('otp_expired');
    expect(await attempt({ currentChallengeId: codes.challengeId })).toBe('otp_expired');
    const { owner: stranger } = await openShop();
    expect(await attempt({}, stranger)).toBe('otp_expired');

    // รหัสเข้าใช้ของเบอร์ใหม่ใช้แทนรหัสเปลี่ยนเบอร์ไม่ได้ และกลับกัน
    const { client, codes: login } = await signInCode(to);
    expect(await attempt(login)).toBe('otp_expired');
    expect(
      (await client.post('/v1/auth/otp/verify', codes)).body.code,
      'รหัสเปลี่ยนเบอร์เข้าใช้ไม่ได้',
    ).toBe('otp_expired');
    const { codes: oldLogin } = await signInCode(phone);
    const asCurrent = await owner.post('/v1/owner-phone/new-code', { ...oldLogin, phone: to });
    expect(asCurrent.body.code).toBe('otp_expired');

    // ยังไม่ได้ยืนยันเบอร์เดิม
    await skipCooldown();
    const { body: unverified } = await owner.post('/v1/owner-phone/current-code');
    expect(await attempt({ currentChallengeId: unverified.challengeId })).toBe('otp_expired');
    expect(await phoneOf(shopId)).toBe(e164(phone));
    // ข้างบนต้องล้มเพราะข้อที่ตั้งใจ ไม่ใช่เพราะรหัสเสียไปแล้ว
    expect(await attempt({})).toBeUndefined();
    expect(await phoneOf(shopId)).toBe(e164(to));
  });

  it('ใส่รหัสเบอร์เดิมผิด 5 ครั้งแล้วใช้ไม่ได้ และไม่ส่ง SMS ไปเบอร์ใหม่', async () => {
    const { owner } = await openShop();
    await skipCooldown();
    const { body } = await owner.post('/v1/owner-phone/current-code');
    const code = lastCode();
    const before = sms.length;
    const attempt = async (text: string) =>
      (
        await owner.post('/v1/owner-phone/new-code', {
          challengeId: body.challengeId,
          code: text,
          phone: newPhone(),
        })
      ).body.code;
    for (let i = 0; i < 5; i += 1) expect(await attempt(wrongCode(code))).toBe('otp_wrong');
    expect(await attempt(code)).toBe('otp_expired');
    expect(sms.length).toBe(before);
  });

  it('การยืนยันเบอร์เดิมใช้ได้ 10 นาที', async () => {
    const { owner, phone, shopId } = await openShop();
    const codes = await prepare(owner, newPhone());
    await admin(
      `UPDATE auth.otp_challenges SET used_at = now() - interval '10 minutes' WHERE id = $1`,
      [codes.currentChallengeId],
    );
    expect((await owner.post('/v1/owner-phone/change', codes)).body.code).toBe('otp_expired');
    expect(await phoneOf(shopId)).toBe(e164(phone));
  });

  it('ส่ง SMS ไปเบอร์ใหม่ไม่สำเร็จ ขอใหม่ได้โดยไม่ต้องเริ่มต้น', async () => {
    let brokenPhone = '';
    const texts: string[] = [];
    const flaky = startApp({
      sendSms: async (phone, text) => {
        if (phone === brokenPhone) throw new Error('ผู้ให้บริการไม่ตอบ');
        texts.push(text);
      },
    });
    const { owner } = await openShop();
    const client = new Client(flaky.app);
    for (const [name, value] of owner.cookies) client.cookies.set(name, value);
    const to = newPhone();
    brokenPhone = e164(to);
    await skipCooldown();
    const { body } = await client.post('/v1/owner-phone/current-code');
    const codes = { challengeId: body.challengeId, code: /\d{6}/.exec(texts[0] ?? '')?.[0] };
    const send = () => client.post('/v1/owner-phone/new-code', { ...codes, phone: to });
    expect((await send()).body.code).toBe('sms_failed');
    brokenPhone = '';
    expect((await send()).status).toBe(200);
    await flaky.close();
  });

  it('บัญชีหนึ่งส่งรหัสหาเบอร์อื่นได้ไม่เกิน 5 ครั้งต่อวัน', async () => {
    const { owner } = await openShop();
    await skipCooldown();
    const { body } = await owner.post('/v1/owner-phone/current-code');
    const codes = { challengeId: body.challengeId, code: lastCode() };
    const results = [];
    for (let i = 0; i < 6; i += 1) {
      const reply = await owner.post('/v1/owner-phone/new-code', { ...codes, phone: newPhone() });
      results.push(reply.body.code ?? 'sent');
    }
    expect(results).toEqual(['sent', 'sent', 'sent', 'sent', 'sent', 'otp_limit']);
  });

  it('กดส่งซ้ำในช่วงรอ 1 นาทีไม่กินโควตาของวัน', async () => {
    const { owner } = await openShop();
    await skipCooldown();
    const { body } = await owner.post('/v1/owner-phone/current-code');
    const codes = { challengeId: body.challengeId, code: lastCode() };
    const to = newPhone();
    const results = [];
    for (let i = 0; i < 6; i += 1) {
      const reply = await owner.post('/v1/owner-phone/new-code', { ...codes, phone: to });
      results.push(reply.body.code ?? 'sent');
    }
    expect(results).toEqual(['sent', ...Array(5).fill('otp_cooldown')]);
    const other = await owner.post('/v1/owner-phone/new-code', { ...codes, phone: newPhone() });
    expect(other.body).toHaveProperty('challengeId');
  });

  it('ส่งพร้อมกันหลายครั้งเปลี่ยนครั้งเดียว', async () => {
    const { owner, phone, shopId } = await openShop();
    const codes = await prepare(owner, newPhone());
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => owner.copy().post('/v1/owner-phone/change', codes)),
    );
    expect(replies.filter(({ status }) => status === 200)).toHaveLength(1);
    const rows = await admin('SELECT 1 FROM auth.phone_changes WHERE old_phone_e164 = $1', [
      e164(phone),
    ]);
    expect(rows).toHaveLength(1);
    const logs = await admin(
      `SELECT 1 FROM pos.audit_logs WHERE shop_id = $1 AND action = 'owner.change_phone'`,
      [shopId],
    );
    expect(logs).toHaveLength(1);
  });

  it('เขียนประวัติไม่ได้ เบอร์ไม่เปลี่ยนและ session อื่นไม่จบ', async () => {
    const { owner, phone, shopId } = await openShop();
    const { client: tablet } = await signInAgain(phone);
    const codes = await prepare(owner, newPhone());
    const real = createDatabase(databaseUrl('pos_app'), () => {});
    const broken = startApp({
      database: {
        ...real,
        withShop: (id, work, ...rest) =>
          real.withShop(
            id,
            (tx) =>
              work({
                query: ((sql: string, ...values: unknown[]) =>
                  sql.includes('INSERT INTO pos.audit_logs')
                    ? Promise.reject(new Error('ล่ม'))
                    : Reflect.apply(tx.query, tx, [sql, ...values])) as typeof tx.query,
              }),
            ...rest,
          ),
      },
    });
    const client = new Client(broken.app);
    for (const [name, value] of owner.cookies) client.cookies.set(name, value);
    expect((await client.post('/v1/owner-phone/change', codes)).status).toBe(500);
    expect(await phoneOf(shopId)).toBe(e164(phone));
    expect((await tablet.get('/v1/staff')).status).toBe(200);
    expect((await owner.post('/v1/owner-phone/change', codes)).status, 'ลองใหม่ได้').toBe(200);
    await broken.close();
    await real.close();
  });

  it('แจ้งเบอร์เดิมทาง SMS ถ้าส่งไม่ได้การเปลี่ยนยังมีผล และ log ไม่มีเบอร์', async () => {
    const { owner, phone } = await openShop();
    const to = newPhone();
    await change(owner, to);
    expect(sms.at(-1)?.phone).toBe(e164(phone));
    expect(sms.at(-1)?.text).toContain(to.slice(-4));
    expect(sms.at(-1)?.text).toContain('7 วัน');

    const second = await openShop();
    const secondTo = newPhone();
    const codes = await prepare(second.owner, secondTo);
    const broken = startApp({
      sendSms: async (number) => {
        throw new TypeError(`ส่งหา ${number} ไม่ได้`);
      },
    });
    const client = new Client(broken.app);
    for (const [name, value] of second.owner.cookies) client.cookies.set(name, value);
    expect((await client.post('/v1/owner-phone/change', codes)).status).toBe(200);
    expect(await phoneOf(second.shopId)).toBe(e164(secondTo));
    const log = [...broken.log, ...server.log].join('');
    expect(log).toContain('phone change notice failed');
    for (const secret of [phone, to, second.phone, secondTo]) {
      expect(log).not.toContain(secret);
      expect(log).not.toContain(secret.slice(1));
    }
    expect(log).not.toContain(`"${codes.code}"`);
    await broken.close();
  });

  it('ประวัติเก็บเบอร์แค่ 4 ตัวท้าย', async () => {
    const { owner, phone, shopId } = await openShop();
    const to = newPhone();
    await change(owner, to);
    await restore(phone);
    const rows = await admin(
      `SELECT action, before, after FROM pos.audit_logs
       WHERE shop_id = $1 AND action LIKE 'owner.%' ORDER BY id`,
      [shopId],
    );
    const [was, now] = [{ phone_end: phone.slice(-4) }, { phone_end: to.slice(-4) }];
    expect(rows).toEqual([
      { action: 'owner.change_phone', before: was, after: now },
      { action: 'owner.restore_phone', before: now, after: was },
    ]);
  });
});

describe('เบอร์ใหม่ที่มีคนใช้อยู่', () => {
  it('เบอร์ของร้านอื่นใช้ไม่ได้ และรู้หลังยืนยันรหัสของเบอร์นั้นเท่านั้น', async () => {
    const mine = await openShop();
    const other = await openShop();
    const codes = await prepare(mine.owner, other.phone);
    const reply = await mine.owner.post('/v1/owner-phone/change', codes);
    expect([reply.status, reply.body.code]).toEqual([409, 'phone_taken']);
    expect(await phoneOf(mine.shopId)).toBe(e164(mine.phone));
    expect(await phoneOf(other.shopId)).toBe(e164(other.phone));
    // ใส่เบอร์อื่นต่อได้โดยไม่ต้องยืนยันเบอร์เดิมใหม่
    expect((await other.owner.get('/v1/staff')).status).toBe(200);
  });

  it('เบอร์เดิมของตัวเองใช้เป็นเบอร์ใหม่ไม่ได้', async () => {
    const { owner, phone } = await openShop();
    await skipCooldown();
    const { body } = await owner.post('/v1/owner-phone/current-code');
    const codes = { challengeId: body.challengeId, code: lastCode() };
    const reply = await owner.post('/v1/owner-phone/new-code', { ...codes, phone });
    expect(reply.body.code).toBe('same_phone');
  });

  it('บัญชีเปล่าจากการลองเข้าใช้ไม่ขวาง และ session ของบัญชีเปล่าใช้ไม่ได้อีก', async () => {
    const { owner, shopId } = await openShop();
    const to = newPhone();
    const { client: empty } = await signInAgain(to);
    expect((await change(owner, to)).status).toBe(200);
    expect(await phoneOf(shopId)).toBe(e164(to));
    expect((await empty.get('/v1/me')).body.owner).toBeNull();
    expect((await empty.post('/v1/shops', newShop)).status).toBe(401);
    expect(await shopOf((await signInAgain(to)).client)).toBe(shopId);
  });

  it('บัญชีที่เริ่มสมัครร้านค้างไว้ถือว่ามีคนใช้', async () => {
    const { owner } = await openShop();
    const to = newPhone();
    await signInAgain(to);
    await admin(
      `INSERT INTO auth.shop_signups (account_id, shop_id)
       SELECT id, uuidv7() FROM auth.accounts WHERE phone_e164 = $1`,
      [e164(to)],
    );
    expect((await change(owner, to)).body.code).toBe('phone_taken');
  });

  it('สมัครร้านพร้อมกับที่ร้านอื่นเปลี่ยนมาใช้เบอร์นั้น สำเร็จฝั่งเดียว', async () => {
    for (let round = 0; round < 6; round += 1) {
      const { owner, shopId } = await openShop();
      const to = newPhone();
      const { client: empty } = await signInAgain(to);
      const codes = await prepare(owner, to);
      const [changed, created] = await Promise.all([
        owner.post('/v1/owner-phone/change', codes),
        empty.post('/v1/shops', newShop),
      ]);
      expect([changed.status, created.status]).toEqual(
        changed.status === 200 ? [200, 401] : [409, 201],
      );
      const winner = changed.status === 200 ? shopId : created.body.id;
      expect(await phoneOf(winner)).toBe(e164(to));
    }
  });
});

describe('เบอร์เดิมเอาเบอร์กลับ', () => {
  it('เข้าใช้ด้วยเบอร์เดิมเห็นว่าถูกเปลี่ยน แล้วเอากลับด้วยรหัสเดิมได้', async () => {
    const { owner: thief, phone, shopId } = await openShop();
    const to = newPhone();
    await change(thief, to);
    const { client: thiefTablet } = await signInAgain(to);

    const { client, codes } = await signInCode(phone);
    const seen = signInResultSchema.parse((await client.post('/v1/auth/otp/verify', codes)).body);
    expect(seen).toMatchObject({ status: 'phone_changed', newPhoneEnd: to.slice(-4) });
    expect((await client.get('/v1/me')).body.owner).toBeNull();

    const reply = await client.post('/v1/auth/phone-restore', codes);
    expect(reply.body).toEqual({ status: 'ok' });
    expect(await shopOf(client)).toBe(shopId);
    expect(await phoneOf(shopId)).toBe(e164(phone));
    expect((await thief.get('/v1/staff')).status).toBe(401);
    expect((await thiefTablet.get('/v1/staff')).status).toBe(401);
    expect((await client.post('/v1/auth/phone-restore', codes)).body.code).toBe('otp_expired');

    // เบอร์ของฝ่ายที่เปลี่ยนไปไม่ได้ร้านนี้อีก และเจ้าของเปลี่ยนเบอร์ใหม่ได้ทันที
    expect(await shopOf((await signInAgain(to)).client)).toBeNull();
    expect((await client.get('/v1/owner-phone')).body).toMatchObject({ changeableAt: null });
    expect((await change(client, newPhone())).status).toBe(200);
  });

  it('รหัสผิดหรือเบอร์ที่ไม่ได้ถูกเปลี่ยนเอากลับไม่ได้', async () => {
    const { owner, phone, shopId } = await openShop();
    const to = newPhone();
    await change(owner, to);
    const { client, codes } = await signInCode(phone);
    const wrong = { ...codes, code: wrongCode(codes.code) };
    expect((await client.post('/v1/auth/phone-restore', wrong)).body.code).toBe('otp_wrong');
    expect((await restore(to)).reply.body.code).toBe('not_restorable');
    expect((await restore(newPhone())).reply.body.code).toBe('not_restorable');
    expect(await phoneOf(shopId)).toBe(e164(to));
  });

  it('ในช่วง 7 วันเปลี่ยนต่ออีกทอดไม่ได้ แม้ยืนยันรหัสไว้ก่อน', async () => {
    const { owner, phone, shopId } = await openShop();
    const to = newPhone();
    await change(owner, to);
    await skipCooldown();
    const reply = await owner.post('/v1/owner-phone/current-code');
    expect([reply.status, reply.body.code]).toEqual([409, 'phone_change_wait']);

    // ตรวจซ้ำตอนเปลี่ยนจริง ไม่ใช่แค่ตอนขอรหัส
    await admin('UPDATE auth.phone_changes SET restored_at = now() WHERE old_phone_e164 = $1', [
      e164(phone),
    ]);
    const codes = await prepare(owner, newPhone());
    await admin('UPDATE auth.phone_changes SET restored_at = NULL WHERE old_phone_e164 = $1', [
      e164(phone),
    ]);
    const again = await owner.post('/v1/owner-phone/change', codes);
    expect(again.body.code).toBe('phone_change_wait');
    expect(await phoneOf(shopId)).toBe(e164(to));
  });

  it('ในช่วง 7 วันเบอร์เดิมไม่ได้บัญชีใหม่ และร้านอื่นเอาไปใช้ไม่ได้', async () => {
    const { owner, phone } = await openShop();
    await change(owner, newPhone());
    await signInAgain(phone);
    expect(await admin('SELECT 1 FROM auth.accounts WHERE phone_e164 = $1', [e164(phone)])).toEqual(
      [],
    );
    const other = await openShop();
    expect((await change(other.owner, phone)).body.code).toBe('phone_taken');
  });

  it('พ้น 7 วันแล้วเอากลับไม่ได้ เบอร์เดิมเปิดร้านใหม่ได้ และร้านเปลี่ยนเบอร์อีกได้', async () => {
    const { owner, phone, shopId } = await openShop();
    const to = newPhone();
    await change(owner, to);
    await endWindow(phone);
    expect((await restore(phone)).reply.body.code).toBe('not_restorable');
    const { client, reply } = await signInAgain(phone);
    expect(reply.body).toEqual({ status: 'ok' });
    expect((await client.post('/v1/shops', newShop)).status).toBe(201);
    expect(await phoneOf(shopId)).toBe(e164(to));
    expect((await owner.get('/v1/owner-phone')).body.changeableAt).toBeNull();
    expect((await change(owner, newPhone())).status).toBe(200);
  });

  it('บนเครื่องขายเอากลับได้เฉพาะของร้านนั้น', async () => {
    const mine = await openShop();
    const other = await openShop();
    const { device } = await enroll(mine.owner, mine.registerId);
    await change(mine.owner, newPhone());
    await change(other.owner, newPhone());
    const attempt = async (phone: string) => {
      const { codes } = await signInCode(phone, device);
      return device.post('/v1/auth/phone-restore', codes);
    };
    expect((await attempt(other.phone)).body.code).toBe('other_shop');
    expect((await attempt(mine.phone)).status).toBe(200);
    expect(await shopOf(device)).toBe(mine.shopId);
    expect(await phoneOf(other.shopId)).not.toBe(e164(other.phone));
  });
});

describe('คำขอที่ชนกัน', () => {
  it('เข้าใช้ด้วยเบอร์เดิมพร้อมกับการเปลี่ยน ไม่เหลือ session ที่ใช้ได้', async () => {
    for (let round = 0; round < 8; round += 1) {
      const { owner, phone, shopId } = await openShop();
      const { client, codes: login } = await signInCode(phone);
      const codes = await prepare(owner, newPhone());
      const [changed, signedIn] = await Promise.all([
        owner.post('/v1/owner-phone/change', codes),
        client.post('/v1/auth/otp/verify', login),
      ]);
      expect(changed.status).toBe(200);
      expect(signedIn.status).toBe(200);
      expect((await client.get('/v1/me')).body.owner).toBeNull();
      expect(await shopOf(owner)).toBe(shopId);
    }
  });

  it('เข้าใช้ด้วยเบอร์ใหม่พร้อมกับที่เบอร์เดิมเอากลับ ไม่เหลือ session ที่ใช้ได้', async () => {
    for (let round = 0; round < 8; round += 1) {
      const { owner, phone, shopId } = await openShop();
      const to = newPhone();
      await change(owner, to);
      const { client: thief, codes: login } = await signInCode(to);
      const { client, codes } = await signInCode(phone);
      const [restored] = await Promise.all([
        client.post('/v1/auth/phone-restore', codes),
        thief.post('/v1/auth/otp/verify', login),
      ]);
      expect(restored.status).toBe(200);
      expect(await shopOf(thief)).toBeNull();
      expect(await shopOf(client)).toBe(shopId);
    }
  });
});

it('รหัสของบัญชีเก่าที่ค้างอยู่ใช้หลังเอาเบอร์กลับไม่ได้', async () => {
  const { owner: thief, phone, shopId } = await openShop();
  await change(thief, newPhone());
  const { client } = await restore(phone);
  expect((await thief.post('/v1/owner-phone/current-code')).status).toBe(401);
  expect((await client.get('/v1/owner-phone')).body.phoneEnd).toBe(phone.slice(-4));
  expect(await phoneOf(shopId)).toBe(e164(phone));
});

describe('รหัสที่ขอก่อนเอาเบอร์กลับ', () => {
  /** ยืนยันเบอร์เดิมครั้งเดียว แล้วเตรียมรหัสของเบอร์ใหม่ไว้สองเบอร์ */
  async function prepareTwo(owner: Client) {
    const first = await prepare(owner, newPhone());
    const { body } = await owner.post('/v1/owner-phone/current-code');
    expect(body.code).toBe('otp_cooldown');
    await skipCooldown();
    const unused = await owner.post('/v1/owner-phone/current-code');
    const unusedCode = lastCode();
    const to = newPhone();
    const added = await owner.post('/v1/owner-phone/new-code', {
      challengeId: unused.body.challengeId,
      code: unusedCode,
      phone: to,
    });
    const second = {
      currentChallengeId: first.currentChallengeId,
      challengeId: added.body.challengeId as string,
      code: lastCode(),
    };
    await skipCooldown();
    const spare = await owner.post('/v1/owner-phone/current-code');
    return { first, second, spare: { challengeId: spare.body.challengeId, code: lastCode() } };
  }

  it('ใช้เปลี่ยนเบอร์อีกไม่ได้ แม้เข้าด้วย PIN ใหม่ แต่ขอรหัสใหม่แล้วเปลี่ยนได้', async () => {
    const { owner, phone, shopId, registerId, ownerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    const signInWithPin = async () => {
      const reply = await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
      expect(reply.status).toBe(200);
    };
    await signInWithPin();
    const { first, second, spare } = await prepareTwo(device);
    expect((await device.post('/v1/owner-phone/change', first)).status).toBe(200);
    expect((await restore(phone)).reply.status).toBe(200);

    await signInWithPin();
    const reused = await device.post('/v1/owner-phone/change', second);
    expect(reused.body.code).toBe('otp_expired');

    // รหัสเบอร์เดิมที่ขอไว้แต่ยังไม่ได้ใส่ก็ใช้ต่อไม่ได้
    await skipCooldown();
    const added = await device.post('/v1/owner-phone/new-code', { ...spare, phone: newPhone() });
    const late = await device.post('/v1/owner-phone/change', {
      currentChallengeId: spare.challengeId,
      challengeId: added.body.challengeId,
      code: lastCode(),
    });
    expect(late.body.code).toBe('otp_expired');
    expect(await phoneOf(shopId)).toBe(e164(phone));

    const to = newPhone();
    expect((await change(device, to)).status).toBe(200);
    expect(await phoneOf(shopId)).toBe(e164(to));
  });

  it('ส่งคำขอเปลี่ยนพร้อมกับการเอาเบอร์กลับ เบอร์เดิมยังเป็นของร้าน', async () => {
    for (let round = 0; round < 6; round += 1) {
      const { owner, phone, shopId } = await openShop();
      const { first, second } = await prepareTwo(owner);
      expect((await owner.post('/v1/owner-phone/change', first)).status).toBe(200);
      const { client, codes } = await signInCode(phone);
      const [restored, changed] = await Promise.all([
        client.post('/v1/auth/phone-restore', codes),
        owner.post('/v1/owner-phone/change', second),
      ]);
      expect(restored.status).toBe(200);
      expect(changed.status).not.toBe(200);
      expect(await phoneOf(shopId)).toBe(e164(phone));
      expect(await shopOf(client)).toBe(shopId);
    }
  });
});

describe('โควตารหัสของเบอร์เดิมในช่วงเอาคืน', () => {
  const skipHour = () =>
    admin(`DELETE FROM auth.rate_limits WHERE expires_at <= now() + interval '1 hour'`);
  const ask = async (client: Client, phone: string) => {
    await skipCooldown();
    const { body } = await client.post('/v1/auth/otp', { phone });
    return (body.code as string | undefined) ?? 'sent';
  };

  it('คนอื่นใช้โควตาของตัวเองหมดแล้ว มือถือเครื่องใหม่และเครื่องขายยังเอาเบอร์กลับได้', async () => {
    for (const useDevice of [false, true]) {
      const { owner, phone, shopId, registerId } = await openShop();
      const { device } = await enroll(owner, registerId);
      expect((await change(owner, newPhone())).status).toBe(200);
      const stranger = new Client(app);
      const results = [];
      for (let i = 0; i < 11; i += 1) {
        if (i % 5 === 0) await skipHour();
        results.push(await ask(stranger, phone));
      }
      expect(results).toEqual([...Array(10).fill('sent'), 'otp_limit']);

      const { client, codes } = await signInCode(phone, useDevice ? device : new Client(app));
      expect((await client.post('/v1/auth/phone-restore', codes)).status).toBe(200);
      expect(await phoneOf(shopId)).toBe(e164(phone));
    }
  });

  it('คนอื่นใส่รหัสผิดจนครบแล้ว มือถือเครื่องใหม่และเครื่องขายยังเอาเบอร์กลับได้', async () => {
    for (const useDevice of [false, true]) {
      const { owner, phone, registerId } = await openShop();
      const { device } = await enroll(owner, registerId);
      expect((await change(owner, newPhone())).status).toBe(200);
      const stranger = new Client(app);
      let last = '';
      for (let i = 0; i < 5; i += 1) {
        const { codes } = await signInCode(phone, stranger);
        const guess = { ...codes, code: wrongCode(codes.code) };
        for (let j = 0; j < 5; j += 1) {
          last = (await stranger.post('/v1/auth/otp/verify', guess)).body.code;
        }
      }
      expect(last).toBe('otp_limit');

      const { client, codes } = await signInCode(phone, useDevice ? device : new Client(app));
      expect((await client.post('/v1/auth/phone-restore', codes)).status).toBe(200);
    }
  });

  it('มีเพดานรวมต่อเบอร์ แม้ขอจากหลายเครือข่าย และเครื่องขายไม่ติดเพดานนี้', async () => {
    const { owner, phone, registerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    expect((await change(owner, newPhone())).status).toBe(200);
    for (let i = 0; i < 50; i += 1) expect(await ask(new Client(app), phone)).toBe('sent');
    expect(await ask(new Client(app), phone)).toBe('otp_limit');
    expect(await ask(device, phone)).toBe('sent');
  });

  it('เครื่องที่ถูกถอดไม่เกิน 30 วันยังมีโควตาของตัวเอง ไม่ว่าถอดก่อนหรือหลังเปลี่ยนเบอร์', async () => {
    const { owner, phone, shopId, registerId } = await openShop();
    const before = await enroll(owner, registerId);
    await owner.post(`/v1/devices/${before.deviceId}/revoke`);
    const after = await enroll(owner, registerId);
    expect((await change(owner, newPhone())).status).toBe(200);
    await owner.post(`/v1/devices/${after.deviceId}/revoke`);
    for (let i = 0; i < 50; i += 1) expect(await ask(new Client(app), phone)).toBe('sent');
    expect(await ask(before.device, phone)).toBe('sent');
    await admin(`UPDATE pos.devices SET revoked_at = now() - interval '31 days' WHERE id = $1`, [
      before.deviceId,
    ]);
    expect(await ask(before.device, phone)).toBe('otp_limit');
    expect((await after.device.get('/v1/device')).status, 'ไม่ได้สิทธิ์อื่น').toBe(401);
    const { client, codes } = await signInCode(phone, after.device);
    expect((await client.post('/v1/auth/phone-restore', codes)).status).toBe(200);
    expect(await phoneOf(shopId)).toBe(e164(phone));
  });
});
