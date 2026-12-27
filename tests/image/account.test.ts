import { randomUUID } from 'node:crypto';
import { hashPin, meSchema, registerListSchema, staffListSchema, verifyPin } from '@pos/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthDatabase } from '../../apps/api/src/platform/index.ts';
import {
  Client,
  createHelpers,
  membershipOffer,
  newPhone,
  newShop,
  ownerPin,
  startApp,
} from './account-client.ts';
import { databaseUrl, queryAs } from './database.ts';

const server = startApp();
const { app, sms } = server;
const { lastCode, signIn, openShop, newCode, enroll } = createHelpers(server);
afterAll(server.close);

const admin = <Row extends object>(sql: string, values: unknown[] = []) =>
  queryAs<Row & Record<string, unknown>>('pos', 'pos', sql, values);
/** ตัด uuid และเวลาออก เพราะเลขสุ่มในนั้นอาจบังเอิญตรงกับ PIN หรือรหัส */
const withoutRandomDigits = (text: string) =>
  text
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '')
    .replace(/"(?:time|responseTime|occurred_at|received_at)":[^,}]+/g, '');
/** วันนี้ตามเวลาไทย */
const today = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const tomorrow = () => new Date(Date.now() + 31 * 3_600_000).toISOString().slice(0, 10);
const wrongCode = (code: string) => (code === '000000' ? '111111' : '000000');

describe('สมัครและสร้างร้าน', () => {
  it('สมัครด้วยเบอร์โทร สร้างร้าน แล้วมีจุดคิดเงินและเจ้าของพร้อมใช้', async () => {
    const { owner, shopId } = await openShop();
    const me = meSchema.parse((await owner.get('/v1/me')).body);
    expect(me).toMatchObject({ device: null, owner: { method: 'otp', shop: { id: shopId } } });
    const { registers } = registerListSchema.parse((await owner.get('/v1/registers')).body);
    expect(registers).toMatchObject([{ code: '01', device: null }]);
    const { staff } = staffListSchema.parse((await owner.get('/v1/staff')).body);
    expect(staff).toMatchObject([{ role: 'owner', name: newShop.ownerName }]);
  });

  it('ร้านที่จด VAT เก็บข้อมูลผู้เสียภาษี และเริ่มใช้วันนี้ตามเวลาไทย', async () => {
    const owner = new Client(app);
    await signIn(owner, newPhone());
    const vat = {
      registered: true,
      legalName: 'บริษัท สมมติ จำกัด',
      taxId: '1234567890121',
      address: 'ที่อยู่สมมติ',
    };
    const { body } = await owner.post('/v1/shops', { ...newShop, vat });
    const rows = await admin(
      `SELECT vat_registered, tax_id, effective_from = (now() AT TIME ZONE 'Asia/Bangkok')::date AS today
       FROM pos.shop_tax_profiles WHERE shop_id = $1`,
      [body.id],
    );
    expect(rows).toEqual([{ vat_registered: true, tax_id: vat.taxId, today: true }]);
  });

  it('ร้านที่ยังไม่จด VAT ก็มีข้อมูลภาษีหนึ่งแถว เพราะเครื่องต้องใช้ก่อนเปิดขาย', async () => {
    const { shopId } = await openShop();
    const rows = await admin(
      'SELECT vat_registered, tax_id FROM pos.shop_tax_profiles WHERE shop_id = $1',
      [shopId],
    );
    expect(rows).toEqual([{ vat_registered: false, tax_id: null }]);
  });

  it('ร้านที่ยังไม่จด VAT ใส่เลขผู้เสียภาษีตอนสมัครได้ และเลขผิดไม่สร้างร้าน', async () => {
    const owner = new Client(app);
    await signIn(owner, newPhone());
    const shop = (taxId: string) => ({ ...newShop, vat: { registered: false, taxId } });
    const refused = await owner.post('/v1/shops', shop('1234567890122'));
    expect(refused.status).toBe(400);
    expect(refused.body.message).toBe('เลขประจำตัวผู้เสียภาษีไม่ถูกต้อง');
    expect((await owner.post('/v1/shops', shop('1-2345-67890-12-1'))).status).toBe(201);
    expect((await owner.get('/v1/shop/tax-profile')).body).toMatchObject({
      vatRegistered: false,
      taxId: '1234567890121',
    });
  });

  it('กดสร้างพร้อมกันหลายครั้งได้ร้านเดียว', async () => {
    const owner = new Client(app);
    await signIn(owner, newPhone());
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => owner.copy().post('/v1/shops', newShop)),
    );
    const created = replies.filter((reply) => reply.status === 201).map((reply) => reply.body.id);
    expect(created.length).toBeGreaterThan(0);
    expect(new Set(created).size).toBe(1);
    expect((await owner.post('/v1/shops', newShop)).body.code).toBe('shop_exists');
    const [row] = await admin(
      `SELECT (SELECT count(*)::int FROM pos.registers WHERE shop_id = $1) AS registers,
              (SELECT count(*)::int FROM pos.staff WHERE shop_id = $1) AS staff,
              (SELECT count(*)::int FROM pos.shop_tax_profiles WHERE shop_id = $1) AS taxes`,
      [created[0]],
    );
    expect(row).toEqual({ registers: 1, staff: 1, taxes: 1 });
  });

  it('ระบบล่มระหว่างสร้างร้าน แล้วทำต่อได้ร้านเดิมกับ PIN ที่กรอกล่าสุด', async () => {
    const phone = newPhone();
    let failures = 0;
    const real = createAuthDatabase(databaseUrl('pos_auth'), () => {});
    const flaky = startApp({
      auth: {
        ...real,
        withAuth: (work) =>
          real.withAuth((tx) =>
            work({
              query: ((sql: string, ...rest: unknown[]) => {
                if (sql.includes('INSERT INTO auth.memberships') && failures++ === 0) {
                  return Promise.reject(new Error('ล่ม'));
                }
                return Reflect.apply(tx.query, tx, [sql, ...rest]);
              }) as typeof tx.query,
            }),
          ),
      },
    });
    const owner = new Client(flaky.app);
    await createHelpers(flaky).signIn(owner, phone);
    expect((await owner.post('/v1/shops', newShop)).status).toBe(500);
    expect((await owner.get('/v1/me')).body.owner.shop).toBeNull();
    const vat = {
      registered: true,
      legalName: 'บริษัท สมมติ จำกัด',
      taxId: '1234567890121',
      address: 'ที่อยู่สมมติ',
    };
    const again = await owner.post('/v1/shops', {
      ...newShop,
      name: 'ชื่อใหม่',
      pin: '937104',
      vat,
    });
    expect(again.status).toBe(201);
    const rows = await admin<{ shop_id: string; name: string; pin_hash: string }>(
      `SELECT g.shop_id, s.name, p.pin_hash FROM auth.accounts a
       JOIN auth.shop_signups g ON g.account_id = a.id
       JOIN pos.shops s ON s.id = g.shop_id JOIN pos.staff p ON p.shop_id = s.id
       WHERE a.phone_e164 = $1`,
      [`+66${phone.slice(1)}`],
    );
    expect(rows).toMatchObject([{ shop_id: again.body.id, name: 'ชื่อใหม่' }]);
    expect(await verifyPin('937104', rows[0]?.pin_hash ?? '')).toBe(true);
    const [state] = await admin(
      `SELECT (SELECT address FROM pos.branches WHERE shop_id = $1) AS address,
         (SELECT vat_registered FROM pos.shop_tax_profiles WHERE shop_id = $1
          ORDER BY effective_from DESC, id DESC LIMIT 1) AS vat,
         (SELECT array_agg(action ORDER BY id) FROM pos.audit_logs WHERE shop_id = $1) AS actions`,
      [again.body.id],
    );
    expect(state).toEqual({
      address: vat.address,
      vat: true,
      actions: ['shop.create', 'shop.resume'],
    });
    await flaky.close();
    await real.close();
  });

  it('ข้อมูลไม่ครบบอกจุดที่ผิดเป็นภาษาไทย และไม่สร้างร้าน', async () => {
    const owner = new Client(app);
    await signIn(owner, newPhone());
    for (const bad of [
      { pin: '123456' },
      { name: ' ' },
      { name: 'ร้าน\u0000' },
      { name: 'ร้าน\ud800' },
      { businessType: 'restaurant' },
    ]) {
      const reply = await owner.post('/v1/shops', { ...newShop, ...bad });
      expect(reply.status).toBe(400);
      expect(reply.body.message).toMatch(/[ก-๙]/);
    }
    expect((await owner.get('/v1/me')).body.owner.shop).toBeNull();
  });
});

describe('รหัส SMS', () => {
  const request = async (client = new Client(app), phone = newPhone()) => {
    const { body } = await client.post('/v1/auth/otp', { phone });
    return { client, phone, challengeId: body.challengeId as string, code: lastCode() };
  };
  const verify = (client: Client, challengeId: string, code: string) =>
    client.post('/v1/auth/otp/verify', { challengeId, code });
  /** ข้ามเวลารอหนึ่งนาที */
  const skipCooldown = () =>
    admin(`DELETE FROM auth.rate_limits WHERE expires_at <= now() + interval '1 minute'`);

  it('ใช้ได้ครั้งเดียว แม้ส่งพร้อมกัน', async () => {
    const { client, challengeId, code } = await request();
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => verify(client.copy(), challengeId, code)),
    );
    expect(replies.filter((reply) => reply.status === 200)).toHaveLength(1);
    expect((await verify(client, challengeId, code)).body.code).toBe('otp_expired');
  });

  it('หมดอายุใน 5 นาที', async () => {
    const { client, challengeId, code } = await request();
    const [row] = await admin(
      `UPDATE auth.otp_challenges SET expires_at = now()
       WHERE id = $1 RETURNING extract(epoch FROM created_at + interval '5 minutes' - now()) > 0 AS fresh`,
      [challengeId],
    );
    expect(row).toEqual({ fresh: true });
    expect((await verify(client, challengeId, code)).body.code).toBe('otp_expired');
  });

  it('ใส่ผิด 5 ครั้งแล้วรหัสที่ถูกก็ใช้ไม่ได้ แม้ลองพร้อมกัน', async () => {
    const { client, challengeId, code } = await request();
    const replies = await Promise.all(
      Array.from({ length: 12 }, () => verify(client, challengeId, wrongCode(code))),
    );
    expect(replies.filter((reply) => reply.body.code === 'otp_wrong')).toHaveLength(5);
    expect((await verify(client, challengeId, code)).body.code).toBe('otp_expired');
  });

  it('ขอรหัสใหม่แล้วจำนวนที่ใส่ผิดไม่เริ่มนับใหม่', async () => {
    const phone = newPhone();
    for (let round = 0; round < 4; round += 1) {
      const { client, challengeId, code } = await request(new Client(app), phone);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await verify(client, challengeId, wrongCode(code));
      }
      await skipCooldown();
    }
    const { client, challengeId, code } = await request(new Client(app), phone);
    expect((await verify(client, challengeId, code)).body.code).toBe('otp_limit');
  });

  it('ขอซ้ำใน 1 นาทีไม่ได้ และเกิน 5 ครั้งต่อชั่วโมงไม่ได้', async () => {
    const phone = newPhone();
    const before = sms.length;
    const again = async () =>
      (await new Client(app).post('/v1/auth/otp', { phone })).body.code ?? 'sent';
    expect([await again(), await again()]).toEqual(['sent', 'otp_cooldown']);
    for (let sent = 1; sent < 5; sent += 1) {
      await skipCooldown();
      expect(await again()).toBe('sent');
    }
    await skipCooldown();
    expect(await again()).toBe('otp_limit');
    expect(sms.length - before).toBe(5);
  });

  it('จำกัดต่อ IP และต่อทั้งระบบ', async () => {
    const client = new Client(app);
    const codes = [];
    for (let i = 0; i < 31; i += 1) {
      codes.push((await client.post('/v1/auth/otp', { phone: newPhone() })).body.code ?? 'sent');
    }
    expect(codes.slice(-2)).toEqual(['sent', 'otp_limit']);

    await admin('DELETE FROM auth.rate_limits');
    const small = startApp({ otpDailyLimit: 2 });
    const replies = [];
    for (let i = 0; i < 3; i += 1) {
      const phone = newPhone();
      replies.push((await new Client(small.app).post('/v1/auth/otp', { phone })).status);
    }
    expect(replies).toEqual([200, 200, 429]);
    expect(small.log.join('')).toContain('daily otp limit reached');
    await small.close();
  });

  it('ส่ง SMS ไม่สำเร็จแล้วบอกตามจริง และขอใหม่ได้ทันที', async () => {
    let broken = true;
    const flaky = startApp({
      sendSms: async () => {
        if (broken) throw new Error('ผู้ให้บริการไม่ตอบ');
      },
    });
    const client = new Client(flaky.app);
    const phone = newPhone();
    expect((await client.post('/v1/auth/otp', { phone })).body.code).toBe('sms_failed');
    broken = false;
    expect((await client.post('/v1/auth/otp', { phone })).status).toBe(200);
    await flaky.close();
  });

  it('เบอร์ที่มีบัญชีกับไม่มีบัญชีได้คำตอบแบบเดียวกัน', async () => {
    const { phone } = await openShop();
    await skipCooldown();
    const known = await new Client(app).post('/v1/auth/otp', { phone });
    const unknown = await new Client(app).post('/v1/auth/otp', { phone: newPhone() });
    expect([known.status, Object.keys(known.body)]).toEqual([
      unknown.status,
      Object.keys(unknown.body),
    ]);
  });

  it('บัญชีที่ถูกปิดเข้าใหม่ไม่ได้ และ session เดิมใช้ไม่ได้ทันที', async () => {
    const { phone, owner } = await openShop();
    await admin('UPDATE auth.accounts SET disabled_at = now() WHERE phone_e164 = $1', [
      `+66${phone.slice(1)}`,
    ]);
    expect((await owner.get('/v1/staff')).status).toBe(401);
    await skipCooldown();
    expect((await signIn(new Client(app), phone)).body.code).toBe('account_disabled');
  });
});

describe('โควตารหัส SMS ทนการแกล้ง', () => {
  const expireCooldowns = () =>
    admin(`UPDATE auth.rate_limits SET expires_at = now() - interval '1 second'
           WHERE expires_at <= now() + interval '1 minute'`);

  it('หลายเบอร์ขอพร้อมกันหลังตัวนับหมดอายุ ไม่มีคำขอใดล้มเหลว', async () => {
    const phones = Array.from({ length: 24 }, newPhone);
    for (let round = 0; round < 3; round += 1) {
      const replies = await Promise.all(
        phones.map((phone) => new Client(app).post('/v1/auth/otp', { phone })),
      );
      expect(new Set(replies.map((reply) => reply.status))).toEqual(new Set([200]));
      await expireCooldowns();
    }
  });

  it('IP ที่ติดเพดานแล้วใช้โควตาของเบอร์อื่นไม่ได้', async () => {
    const bad = new Client(app);
    for (let i = 0; i < 30; i += 1) await bad.post('/v1/auth/otp', { phone: newPhone() });
    const phone = newPhone();
    for (let i = 0; i < 12; i += 1) await bad.post('/v1/auth/otp', { phone });
    expect((await new Client(app).post('/v1/auth/otp', { phone })).status).toBe(200);
  });

  it('คนนอกใช้โควตาหมดแล้ว เจ้าของยังเข้าได้จากมือถือเดิมและจากเครื่องขายของร้าน', async () => {
    const { owner, phone, registerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    const other = await openShop();
    const { device: otherDevice } = await enroll(other.owner, other.registerId);
    await owner.post('/v1/auth/logout');
    const bad = new Client(app);
    for (let round = 0; round < 4; round += 1) {
      await expireCooldowns();
      const { body } = await bad.post('/v1/auth/otp', { phone });
      for (let i = 0; i < 5; i += 1) {
        await bad.post('/v1/auth/otp/verify', {
          challengeId: body.challengeId,
          code: wrongCode(lastCode()),
        });
      }
    }
    await expireCooldowns();
    const stranger = await new Client(app).post('/v1/auth/otp', { phone });
    expect(stranger.body.code, 'คนนอกใช้โควตาของตัวเองหมดแล้ว').toBe('otp_limit');
    expect((await signIn(owner, phone)).status).toBe(200);
    await expireCooldowns();
    expect((await signIn(device, phone)).status).toBe(200);
    await expireCooldowns();
    const fromOther = await otherDevice.post('/v1/auth/otp', { phone });
    expect(fromOther.body.code, 'เครื่องของร้านอื่น').toBe('otp_limit');
  });
});

describe('session และคุกกี้', () => {
  it('สคริปต์ในหน้าอ่านไม่ได้ และเว็บอื่นใช้แทนไม่ได้', async () => {
    const { setCookie } = await signIn(new Client(app), newPhone());
    expect(setCookie).toHaveLength(2);
    expect(setCookie[0]).toMatch(/^__Host-pos_session=[\w-]{43}; Path=\/; Max-Age=2592000; /);
    expect(setCookie[1]).toMatch(/^__Host-pos_known=[\w-]{43}; Path=\/; /);
    for (const cookie of setCookie) {
      expect(cookie).toMatch(/; Secure; HttpOnly; SameSite=Strict$/);
    }
  });

  it('ออกจากระบบแล้ว token เดิมใช้ไม่ได้', async () => {
    const { owner } = await openShop();
    const stolen = owner.copy();
    await owner.post('/v1/auth/logout');
    expect(owner.cookies.has('__Host-pos_session')).toBe(false);
    expect((await stolen.get('/v1/staff')).status).toBe(401);
  });

  it('หมดอายุแล้วใช้ไม่ได้', async () => {
    const { owner, shopId } = await openShop();
    await admin(
      `UPDATE auth.sessions SET expires_at = now() WHERE account_id =
         (SELECT account_id FROM auth.memberships WHERE shop_id = $1)`,
      [shopId],
    );
    expect((await owner.get('/v1/staff')).body.code).toBe('owner_required');
  });
});

describe('จับคู่เครื่อง', () => {
  it('ใช้รหัสได้ครั้งเดียว แม้หลายเครื่องส่งพร้อมกัน', async () => {
    const { owner, registerId, shopId } = await openShop();
    const code = await newCode(owner, registerId);
    const replies = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        new Client(app).post('/v1/devices/enroll', { code, label: `เครื่อง ${i}` }),
      ),
    );
    expect(replies.map((reply) => reply.status).sort()).toEqual([201, 400, 400, 400, 400]);
    expect(replies.find((reply) => reply.status === 201)?.body).toEqual({
      shopId,
      branchId: expect.any(String),
      registerId,
      deviceId: expect.any(String),
    });
  });

  it('รหัสหมดอายุใน 10 นาที และรหัสใหม่ทำให้รหัสเก่าของจุดเดิมใช้ไม่ได้', async () => {
    const { owner, registerId } = await openShop();
    const old = await newCode(owner, registerId);
    const fresh = await newCode(owner, registerId);
    const enrollWith = (code: string) =>
      new Client(app).post('/v1/devices/enroll', { code, label: 'ก' });
    expect((await enrollWith(old)).body.code).toBe('code_wrong');
    const [row] = await admin(
      `UPDATE auth.device_enrollments SET expires_at = now()
       WHERE register_id = $1 AND used_at IS NULL
       RETURNING expires_at <= now() + interval '10 minutes' AS short`,
      [registerId],
    );
    expect(row).toEqual({ short: true });
    expect((await enrollWith(fresh)).body.code).toBe('code_wrong');
  });

  it('ใส่ผิดเกิน 10 ครั้งแล้วรหัสที่ถูกก็ใช้ไม่ได้', async () => {
    const { owner, registerId } = await openShop();
    const code = await newCode(owner, registerId);
    const guesser = new Client(app);
    const wrong = code === '00000000' ? '11111111' : '00000000';
    for (let i = 0; i < 10; i += 1) {
      await guesser.post('/v1/devices/enroll', { code: wrong, label: 'ก' });
    }
    const reply = await guesser.post('/v1/devices/enroll', { code, label: 'ก' });
    expect(reply.body.code).toBe('code_limit');
  });

  const prefixesOf = async (deviceId: string) =>
    (
      await admin<{ prefix: string }>(
        'SELECT prefix FROM pos.doc_series WHERE device_id = $1 ORDER BY prefix',
        [deviceId],
      )
    ).map(({ prefix }) => prefix);

  it('จับคู่แล้วได้ชุดเลขครบทุกชนิด จับคู่จุดเดิมซ้ำได้ชุดใหม่ และชุดเดิมยังอยู่', async () => {
    const { owner, registerId } = await openShop();
    const first = await enroll(owner, registerId);
    const second = await enroll(owner, registerId);
    expect(await prefixesOf(first.deviceId)).toEqual(['A01A', 'C01A', 'F01A', 'R01A', 'V01A']);
    expect(await prefixesOf(second.deviceId)).toEqual(['A01B', 'C01B', 'F01B', 'R01B', 'V01B']);

    const other = await openShop();
    const { deviceId } = await enroll(other.owner, other.registerId);
    expect(await prefixesOf(deviceId), 'แต่ละร้านนับแยกกัน').toContain('R01A');
  });

  it('เครื่องใหม่แทนเครื่องเดิมทันที และเครื่องเดิมรู้ว่าถูกถอด', async () => {
    const { owner, registerId } = await openShop();
    const first = await enroll(owner, registerId);
    await newCode(owner, registerId);
    expect((await first.device.get('/v1/device')).status, 'ยังไม่มีใครใช้รหัส').toBe(200);
    const second = await enroll(owner, registerId);
    expect((await first.device.get('/v1/device')).body.code).toBe('device_revoked');
    expect((await first.device.get('/v1/me')).body.device.status).toBe('revoked');
    expect((await second.device.get('/v1/device')).body.device.id).toBe(second.deviceId);
    const { body } = await owner.get('/v1/registers');
    expect(body.registers[0].device.id).toBe(second.deviceId);
    expect((await first.device.post('/v1/devices/enroll', { code: '1', label: 'ก' })).status).toBe(
      400,
    );
  });

  it('จับคู่เข้าจุดเดียวกันพร้อมกันสองทาง เหลือเครื่องที่ใช้ได้เครื่องเดียว', async () => {
    const { owner, registerId, phone } = await openShop();
    const code = await newCode(owner, registerId);
    await admin('DELETE FROM auth.rate_limits');
    const tablet = new Client(app);
    await signIn(tablet, phone);
    const devices = [new Client(app), tablet];
    const replies = await Promise.all([
      devices[0]?.post('/v1/devices/enroll', { code, label: 'ก' }),
      devices[1]?.post('/v1/devices/enroll', { registerId, label: 'ข' }),
    ]);
    expect(replies.map((reply) => reply?.status)).toEqual([201, 201]);
    const statuses = await Promise.all(
      devices.map(async (device) => (await device.get('/v1/device')).status),
    );
    expect(statuses.sort()).toEqual([200, 401]);
    const prefixes = await Promise.all(replies.map((reply) => prefixesOf(reply?.body.deviceId)));
    expect(prefixes.map((list) => list.find((prefix) => prefix.startsWith('R'))).sort()).toEqual([
      'R01A',
      'R01B',
    ]);
  });

  it('ถอดเครื่องแล้วคำขอถัดไปถูกปฏิเสธ รวมถึงสิทธิ์เจ้าของที่เปิดค้างบนเครื่องนั้น', async () => {
    const { owner, registerId, ownerId } = await openShop();
    const { device, deviceId } = await enroll(owner, registerId);
    await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
    expect((await device.get('/v1/staff')).status).toBe(200);
    expect((await owner.post(`/v1/devices/${deviceId}/revoke`)).status).toBe(200);
    expect((await owner.post(`/v1/devices/${deviceId}/revoke`)).status, 'กดซ้ำได้').toBe(200);
    expect((await device.get('/v1/device')).status).toBe(401);
    expect((await device.get('/v1/staff')).status).toBe(401);
  });

  it('เจ้าของใช้เครื่องตัวเองเป็นเครื่องขาย แล้วสิทธิ์เจ้าของในเครื่องนั้นจบทันที', async () => {
    const { owner, registerId } = await openShop();
    const stolen = owner.copy();
    const reply = await owner.post('/v1/devices/enroll', { registerId, label: 'ก' });
    expect(reply.status).toBe(201);
    expect((await owner.get('/v1/me')).body).toMatchObject({
      device: { status: 'active' },
      owner: null,
    });
    expect((await stolen.get('/v1/staff')).status, 'token เดิม').toBe(401);
    expect(
      (await owner.post('/v1/devices/enroll', { code: '12345678', label: 'ก' })).body.code,
    ).toBe('device_enrolled');
  });

  it('เพิ่มจุดคิดเงินพร้อมกันได้เลขไม่ซ้ำ', async () => {
    const { owner } = await openShop();
    const replies = await Promise.all(
      Array.from({ length: 4 }, (_, i) => owner.post('/v1/registers', { name: `จุด ${i}` })),
    );
    expect(replies.map((reply) => reply.body.code).sort()).toEqual(['02', '03', '04', '05']);
  });

  it('ตั้งจุดเป็นรับออเดอร์อย่างเดียวได้ เครื่องอื่นรู้ และมีประวัติ', async () => {
    const { owner, registerId, shopId } = await openShop();
    const { body: added } = await owner.post('/v1/registers', { name: 'จุด 2' });
    expect(added.takesPayment).toBe(true);
    const { device } = await enroll(owner, registerId);
    const path = `/v1/registers/${added.id}`;
    // ส่งซ้ำได้ผลเดิมและลงประวัติครั้งเดียว
    for (let i = 0; i < 2; i += 1) {
      expect((await owner.patch(path, { takesPayment: false })).status).toBe(200);
    }
    const listed = async () => {
      const { registers } = registerListSchema.parse((await owner.get('/v1/registers')).body);
      return registers.map(({ takesPayment }) => takesPayment);
    };
    expect(await listed()).toEqual([true, false]);
    const { body: pulled } = await device.get('/v1/sync/pull?from=0');
    const rows = (pulled.registers as { id: string; takesPayment: boolean }[]).map(
      ({ id, takesPayment }) => [id, takesPayment],
    );
    expect(Object.fromEntries(rows)).toEqual({ [registerId]: true, [added.id]: false });
    expect((await owner.patch(path, { takesPayment: true })).status).toBe(200);
    expect(await listed()).toEqual([true, true]);
    const logs = await admin<{ before: unknown; after: unknown }>(
      `SELECT before, after FROM pos.audit_logs
       WHERE shop_id = $1 AND action = 'register.update' ORDER BY id`,
      [shopId],
    );
    const at = (takes: boolean) => ({ name: 'จุด 2', takes_payment: takes });
    expect(logs).toEqual([
      { before: at(true), after: at(false) },
      { before: at(false), after: at(true) },
    ]);
  });

  it('ร้านเหลือจุดที่รับเงินได้อย่างน้อยหนึ่งจุดเสมอ แม้กดพร้อมกัน', async () => {
    const { owner, registerId } = await openShop();
    const orderOnly = (id: string) => owner.patch(`/v1/registers/${id}`, { takesPayment: false });
    const refused = { status: 409, body: { code: 'last_paying_register' } };
    expect(await orderOnly(registerId)).toMatchObject(refused);
    expect(await orderOnly(randomUUID())).toMatchObject({ status: 404 });
    for (let round = 0; round < 5; round += 1) {
      const { body } = await owner.post('/v1/registers', { name: `จุด ${round}` });
      const { registers } = registerListSchema.parse((await owner.get('/v1/registers')).body);
      const paying = registers.filter(({ takesPayment }) => takesPayment).map(({ id }) => id);
      expect(paying).toContain(body.id);
      const replies = await Promise.all(paying.map(orderOnly));
      expect(replies.map(({ status }) => status).sort()).toEqual([200, 409]);
    }
  });

  it('เครื่องได้ข้อมูลที่ใช้ตรวจ PIN ตอนไม่มีเน็ต', async () => {
    const { owner, registerId } = await openShop();
    await owner.post('/v1/staff', { name: 'คนขาย', pin: '4829' });
    const { device } = await enroll(owner, registerId);
    const { body } = await device.get('/v1/device');
    expect(body.register).toMatchObject({ id: registerId, code: '01' });
    expect(body.staff.map((person: { role: string }) => person.role)).toEqual(['owner', 'cashier']);
    expect(await verifyPin(ownerPin, body.staff[0].pinHash)).toBe(true);
    expect(await verifyPin('4829', body.staff[1].pinHash)).toBe(true);
  });
});

describe('PIN เจ้าของบนเครื่องขาย', () => {
  const pinAt = (device: Client, staffId: string, pin: string) =>
    device.post('/v1/auth/pin', { staffId, pin });
  const wrong = '000000';

  it('เปิดงานประจำวันได้ 30 นาที แต่จับคู่เครื่องและแก้ PIN เจ้าของไม่ได้', async () => {
    const { owner, registerId, ownerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    const reply = await pinAt(device, ownerId, ownerPin);
    expect(reply.setCookie[0]).toContain('Max-Age=1800;');
    expect((await device.post('/v1/staff', { name: 'คนขาย', pin: '4829' })).status).toBe(201);
    const blocked = [
      await device.post('/v1/registers', { name: 'จุดใหม่' }),
      await device.post('/v1/devices/enrollment-codes', { registerId }),
      await device.patch(`/v1/staff/${ownerId}`, { pin: '937104' }),
    ];
    expect(blocked.map((item) => item.body.code)).toEqual(Array(3).fill('otp_required'));
  });

  it('token ของ PIN ใช้ได้เฉพาะคู่กับเครื่องเดิม และ PIN ใช้จากเครื่องที่ไม่ได้จับคู่ไม่ได้', async () => {
    const { owner, registerId, ownerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    await pinAt(device, ownerId, ownerPin);
    const thief = new Client(app);
    thief.cookies.set('__Host-pos_session', device.cookies.get('__Host-pos_session') ?? '');
    expect((await thief.get('/v1/staff')).status).toBe(401);
    expect((await pinAt(new Client(app), ownerId, ownerPin)).body.code).toBe('device_required');
  });

  it('ผิด 5 ครั้งพัก 1 นาที แม้ยิงพร้อมกัน และครบ 20 ครั้งต้องใช้ SMS', async () => {
    const { owner, registerId, ownerId, phone } = await openShop();
    const { device } = await enroll(owner, registerId);
    const burst = await Promise.all(
      Array.from({ length: 12 }, () => pinAt(device, ownerId, wrong)),
    );
    expect(burst.filter((reply) => reply.body.code === 'pin_wrong')).toHaveLength(5);
    expect((await pinAt(device, ownerId, ownerPin)).body.code).toBe('pin_pause');

    const skipPause = () => admin('DELETE FROM auth.rate_limits WHERE hits = 1');
    for (let round = 0; round < 3; round += 1) {
      await skipPause();
      for (let i = 0; i < 5; i += 1) await pinAt(device, ownerId, wrong);
    }
    await skipPause();
    expect((await pinAt(device, ownerId, ownerPin)).body.code).toBe('pin_limit');

    // ตั้ง PIN ใหม่ด้วย SMS บนเครื่องเดิม แล้วใช้ PIN ใหม่ได้ทันที
    expect((await signIn(device, phone)).status).toBe(200);
    expect((await device.patch(`/v1/staff/${ownerId}`, { pin: '937104' })).status).toBe(200);
    expect((await pinAt(device, ownerId, '937104')).status).toBe(200);
  });

  it('ใส่ถูกไม่นับเป็นครั้งที่ผิด', async () => {
    const { owner, registerId, ownerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    for (let i = 0; i < 11; i += 1) {
      expect((await pinAt(device, ownerId, ownerPin)).status).toBe(200);
    }
  });

  it('PIN คนขายเปิดสิทธิ์เจ้าของไม่ได้', async () => {
    const { owner, registerId } = await openShop();
    const { body: cashier } = await owner.post('/v1/staff', { name: 'คนขาย', pin: '4829' });
    const { device } = await enroll(owner, registerId);
    expect((await pinAt(device, cashier.id, '482900')).body.code).toBe('pin_wrong');
  });
});

describe('ลืม PIN และพนักงาน', () => {
  it('เจ้าของยืนยันด้วย SMS บนเครื่องขายได้ 30 นาที ส่วนเบอร์ร้านอื่นใช้ไม่ได้', async () => {
    const { owner, registerId, phone } = await openShop();
    const other = await openShop();
    const { device } = await enroll(owner, registerId);
    await admin('DELETE FROM auth.rate_limits');
    expect((await signIn(device, other.phone)).body.code).toBe('other_shop');
    expect((await device.get('/v1/me')).body.owner).toBeNull();
    const reply = await signIn(device, phone);
    expect(reply.setCookie[0]).toContain('Max-Age=1800;');
    expect((await device.get('/v1/me')).body.owner).toMatchObject({ method: 'otp' });
    const stranger = newPhone();
    expect((await signIn(device, stranger)).body.code).toBe('other_shop');
    expect(
      await admin('SELECT 1 FROM auth.accounts WHERE phone_e164 = $1', [`+66${stranger.slice(1)}`]),
    ).toEqual([]);
  });

  it('เปลี่ยน PIN เจ้าของแล้วสิทธิ์ที่เปิดด้วย PIN เก่าจบทันที', async () => {
    const { owner, registerId, ownerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
    await owner.patch(`/v1/staff/${ownerId}`, { pin: '937104' });
    expect((await device.get('/v1/staff')).status).toBe(401);
  });

  it('ใส่ PIN เก่าระหว่างที่กำลังเปลี่ยน ไม่ได้สิทธิ์ที่ใช้ต่อได้', async () => {
    const { owner, registerId, ownerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    const pins = ['937104', ownerPin];
    for (const [index, next] of pins.entries()) {
      const old = index === 0 ? ownerPin : (pins[0] ?? '');
      const tries = Array.from({ length: 4 }, () => device.copy());
      const [changed] = await Promise.all([
        owner.patch(`/v1/staff/${ownerId}`, { pin: next }),
        ...tries.map((client) => client.post('/v1/auth/pin', { staffId: ownerId, pin: old })),
      ]);
      expect(changed.status).toBe(200);
      const after = await Promise.all(tries.map((client) => client.get('/v1/staff')));
      expect(after.map((reply) => reply.status)).toEqual([401, 401, 401, 401]);
      await admin('DELETE FROM auth.rate_limits');
    }
  });

  it('มือถือหาย: เข้าด้วยเครื่องใหม่แล้วเปลี่ยน PIN ตัดสิทธิ์มือถือเดิมทันที', async () => {
    const { owner: lost, phone, ownerId } = await openShop();
    await admin('DELETE FROM auth.rate_limits');
    const owner = new Client(app);
    await signIn(owner, phone);
    expect((await owner.patch(`/v1/staff/${ownerId}`, { pin: '937104' })).status).toBe(200);
    expect((await lost.get('/v1/staff')).status).toBe(401);
    expect((await owner.get('/v1/staff')).status).toBe(200);
  });

  it('คนขายใส่รหัส SMS ผิดบนเครื่องขาย ไม่กันมือถือของเจ้าของ', async () => {
    const { owner, phone, registerId } = await openShop();
    // มือถืออีกเครื่องของเจ้าของที่กลายเป็นเครื่องขาย
    const device = owner.copy();
    await device.post('/v1/devices/enroll', { registerId, label: 'ก' });
    const expire = () => admin('DELETE FROM auth.rate_limits WHERE hits = 1');
    for (let round = 0; round < 4; round += 1) {
      const { body } = await device.post('/v1/auth/otp', { phone });
      for (let i = 0; i < 5; i += 1) {
        await device.post('/v1/auth/otp/verify', {
          challengeId: body.challengeId,
          code: wrongCode(lastCode()),
        });
      }
      await expire();
    }
    expect((await signIn(device, phone)).body.code).toBe('otp_limit');
    expect((await signIn(owner, phone)).status).toBe(200);
  });

  it('PIN ใหม่ที่ผิดรูปแบบถูกปฏิเสธโดยไม่จบ session อื่น', async () => {
    const { owner, registerId, ownerId } = await openShop();
    const { device } = await enroll(owner, registerId);
    await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
    expect((await owner.patch(`/v1/staff/${ownerId}`, { pin: '4829' })).status).toBe(400);
    expect((await device.get('/v1/staff')).status).toBe(200);
  });

  it('PIN ต้องยาวตามบทบาท เลิกใช้คนขายได้ แต่เลิกใช้เจ้าของไม่ได้', async () => {
    const { owner, ownerId } = await openShop();
    const { body: cashier } = await owner.post('/v1/staff', { name: 'คนขาย', pin: '4829' });
    const change = (id: string, body: object) => owner.patch(`/v1/staff/${id}`, body);
    expect((await change(cashier.id, { pin: '482915' })).status).toBe(400);
    expect((await change(ownerId, { pin: '4829' })).status).toBe(400);
    expect((await change(ownerId, { archived: true })).body.code).toBe('last_owner');
    expect((await change(cashier.id, { name: 'ชื่อใหม่', pin: '7316' })).body.name).toBe('ชื่อใหม่');
    expect((await change(cashier.id, { archived: true })).status).toBe(200);
    expect((await change(cashier.id, { name: 'ข' })).status).toBe(404);
    expect((await owner.get('/v1/staff')).body.staff).toHaveLength(1);
  });
});

it('ทุกการเปลี่ยนพนักงาน PIN เครื่อง และจุดคิดเงินมีประวัติ โดยไม่มี PIN', async () => {
  const { owner, registerId, ownerId, shopId } = await openShop();
  const { body: cashier } = await owner.post('/v1/staff', { name: 'คนขาย', pin: '4829' });
  await owner.patch(`/v1/staff/${cashier.id}`, { pin: '7316' });
  await owner.patch(`/v1/staff/${cashier.id}`, { archived: true });
  await owner.post('/v1/registers', { name: 'จุดใหม่' });
  const { deviceId } = await enroll(owner, registerId);
  await owner.post(`/v1/devices/${deviceId}/revoke`);
  const logs = await admin<{ action: string }>(
    'SELECT * FROM pos.audit_logs WHERE shop_id = $1 ORDER BY id',
    [shopId],
  );
  expect(logs.map((entry) => entry.action)).toEqual([
    'shop.create',
    'staff.create',
    'staff.update',
    'staff.archive',
    'register.create',
    'device.enroll',
    'device.revoke',
  ]);
  expect(logs.every((entry) => entry.actor_staff_id === ownerId)).toBe(true);
  const text = withoutRandomDigits(JSON.stringify(logs));
  for (const secret of ['4829', '7316', 'pbkdf2']) expect(text).not.toContain(secret);
});

describe('ใครเรียก API ไหนได้', () => {
  const modifierGroup = (id: string, name: string) => ({
    id,
    name,
    minSelect: 0,
    maxSelect: 1,
    modifiers: [
      { id: randomUUID(), name: 'ก', priceSatang: 0, isDefault: false, isAvailable: true },
    ],
  });
  const membershipNotice = (id: string, payerName = 'ผู้โอนสมมติ') => ({
    id,
    plan: 'month',
    amountSatang: membershipOffer.amounts.month,
    payerName,
    transferredAt: new Date().toISOString(),
  });
  type Shop = Awaited<ReturnType<typeof openShop>> & {
    cashierId: string;
    deviceId: string;
    productId: string;
    categoryId: string;
    modifierGroupId: string;
    tableId: string;
    ticketId: string;
    quarantineId: string;
    noticeId: string;
    paymentId: string;
    shiftId: string;
  };
  let own: Shop;
  let other: Shop;
  let clients: Record<'nobody' | 'device' | 'pin' | 'otp', Client>;
  let operator: Client;

  beforeAll(async () => {
    const prepare = async () => {
      const shop = await openShop();
      const { body } = await shop.owner.post('/v1/staff', { name: 'คนขายลับ', pin: '4829' });
      const { device, deviceId } = await enroll(shop.owner, shop.registerId);
      const [categoryId, productId] = [randomUUID(), randomUUID()];
      await shop.owner.post('/v1/categories', { id: categoryId, name: 'หมวดลับ' });
      const product = { id: productId, name: 'สินค้าลับ', priceSatang: 100, costSatang: 50 };
      await shop.owner.post('/v1/products', { ...product, categoryId, barcodes: ['88500001'] });
      const modifierGroupId = randomUUID();
      await shop.owner.post('/v1/modifier-groups', modifierGroup(modifierGroupId, 'กลุ่มลับ'));
      const tableId = randomUUID();
      await shop.owner.post('/v1/tables', {
        tables: [{ id: tableId, name: 'โต๊ะลับ', zone: null }],
      });
      const quarantineId = randomUUID();
      await admin(
        `WITH op AS (
           INSERT INTO pos.sync_ops
             (shop_id, op_id, device_id, device_seq, op_type, payload_hash, status)
           VALUES ($1, $2, $3, 1, 'order.create', 'x', 'quarantined'))
         INSERT INTO pos.sync_quarantine (shop_id, op_id, payload, error_code)
         VALUES ($1, $2, '{}', 'device_revoked')`,
        [shop.shopId, quarantineId, deviceId],
      );
      const ticketId = randomUUID();
      const line = { productId, name: 'สินค้าลับ', sellBy: 'piece', unitName: 'ชิ้น', modifiers: [] };
      const price = { modifiersSatang: 0, unitPriceSatang: 100, taxCategory: 'vat' };
      await device.post('/v1/sync/push', {
        deviceId,
        pendingCount: 1,
        operations: [
          {
            opId: randomUUID(),
            seq: 2,
            type: 'ticket.order',
            entityId: ticketId,
            occurredAt: new Date().toISOString(),
            payload: {
              table: { id: tableId, name: 'โต๊ะลับ' },
              openedBy: shop.ownerId,
              openedAt: new Date().toISOString(),
              orderedBy: shop.ownerId,
              items: [
                {
                  id: randomUUID(),
                  qtyMilli: 1000,
                  line: { ...line, ...price, trackStock: false },
                },
              ],
            },
          },
        ],
      });
      const noticeId = randomUUID();
      const paymentId = randomUUID();
      await shop.owner.post(
        '/v1/shop/membership/notices',
        membershipNotice(noticeId, `ผู้โอนของ ${shop.shopId}`),
      );
      await admin(
        `INSERT INTO pos.subscription_payments
           (shop_id, id, plan, amount_satang, period_from, period_to, method, recorded_by, paid_at)
         VALUES ($1, $2, 'month', 100, '2027-01-01', '2027-01-31', 'cash', 'ทีมงานลับ', now())`,
        [shop.shopId, paymentId],
      );
      const shiftId = randomUUID();
      await admin(
        `INSERT INTO pos.shifts
           (shop_id, id, register_id, device_id, opened_by, opened_at, opening_float_satang)
         VALUES ($1, $2, $3, $4, $5, now(), 0)`,
        [shop.shopId, shiftId, shop.registerId, deviceId, shop.ownerId],
      );
      const items = { categoryId, productId, modifierGroupId, tableId, ticketId, quarantineId };
      const ids = { deviceId, ...items, noticeId, paymentId, shiftId };
      return { ...shop, ...ids, device, cashierId: body.id as string };
    };
    const mine = await prepare();
    own = mine;
    other = await prepare();
    const pin = mine.device.copy();
    await pin.post('/v1/auth/pin', { staffId: mine.ownerId, pin: ownerPin });
    const staff = await openShop();
    server.operatorPhones.push(`+66${staff.phone.slice(1)}`);
    operator = staff.owner;
    clients = { nobody: new Client(app), device: mine.device, pin, otp: mine.owner };
  });

  /** คำขอที่ถูกต้องแต่ชี้ไปที่ข้อมูลของร้านที่ให้มา API ใหม่ต้องเพิ่มที่นี่ */
  const requests: Record<string, (target: Shop) => [url: string, payload?: object]> = {
    'POST /v1/auth/otp': () => ['/v1/auth/otp', { phone: newPhone() }],
    'POST /v1/auth/otp/verify': () => [
      '/v1/auth/otp/verify',
      { challengeId: randomUUID(), code: '482915' },
    ],
    'POST /v1/auth/phone-restore': () => [
      '/v1/auth/phone-restore',
      { challengeId: randomUUID(), code: '482915' },
    ],
    'GET /v1/owner-phone': (shop) => [`/v1/owner-phone?shop_id=${shop.shopId}`],
    'POST /v1/owner-phone/current-code': (shop) => [
      '/v1/owner-phone/current-code',
      { phone: shop.phone },
    ],
    'POST /v1/owner-phone/new-code': () => [
      '/v1/owner-phone/new-code',
      { challengeId: randomUUID(), code: '482915', phone: newPhone() },
    ],
    'POST /v1/owner-phone/change': () => [
      '/v1/owner-phone/change',
      { currentChallengeId: randomUUID(), challengeId: randomUUID(), code: '482915' },
    ],
    'GET /v1/owner-id-card-name': (shop) => [`/v1/owner-id-card-name?shop_id=${shop.shopId}`],
    'PUT /v1/owner-id-card-name': (shop) => [
      `/v1/owner-id-card-name?shop_id=${shop.shopId}`,
      { name: 'ถูกแก้ สมมติ' },
    ],
    'POST /v1/recoveries/code': (shop) => [
      `/v1/recoveries/code?shop_id=${shop.shopId}`,
      { phone: newPhone() },
    ],
    'POST /v1/recoveries': (shop) => [
      `/v1/recoveries?device_id=${shop.deviceId}`,
      { challengeId: randomUUID(), code: '482915' },
    ],
    'POST /v1/recoveries/without-device': (shop) => [
      `/v1/recoveries/without-device?shop_id=${shop.shopId}`,
    ],
    'GET /v1/recoveries/current': (shop) => [`/v1/recoveries/current?shop_id=${shop.shopId}`],
    'POST /v1/recoveries/cancel': (shop) => [`/v1/recoveries/cancel?shop_id=${shop.shopId}`],
    'POST /v1/recoveries/:id/object': () => [`/v1/recoveries/${randomUUID()}/object`],
    'POST /v1/recoveries/complete': (shop) => [
      `/v1/recoveries/complete?shop_id=${shop.shopId}`,
      { pin: '739154' },
    ],
    'GET /v1/operator/recoveries': () => ['/v1/operator/recoveries'],
    'GET /v1/operator/recoveries/:id': () => [`/v1/operator/recoveries/${randomUUID()}`],
    'POST /v1/operator/recoveries/approval-code': () => ['/v1/operator/recoveries/approval-code'],
    'POST /v1/operator/recoveries/:id/link': (shop) => [
      `/v1/operator/recoveries/${randomUUID()}/link`,
      { shopId: shop.shopId, reason: 'สมมติ', evidence: ['หนึ่ง', 'สอง'] },
    ],
    'POST /v1/operator/recoveries/:id/check': () => [
      `/v1/operator/recoveries/${randomUUID()}/check`,
      { code: '12345678', live: true, faceMatches: true, name: 'สมมติ ตัวอย่าง' },
    ],
    'POST /v1/operator/recoveries/:id/approve': () => [
      `/v1/operator/recoveries/${randomUUID()}/approve`,
      { challengeId: randomUUID(), code: '482915' },
    ],
    'POST /v1/operator/recoveries/:id/reject': () => [
      `/v1/operator/recoveries/${randomUUID()}/reject`,
      { reason: 'สมมติ' },
    ],
    'POST /v1/operator/recoveries/:id/settle': () => [
      `/v1/operator/recoveries/${randomUUID()}/settle`,
      { challengeId: randomUUID(), code: '482915', result: 'failed', reason: 'สมมติ' },
    ],
    'POST /v1/auth/pin': (shop) => ['/v1/auth/pin', { staffId: shop.ownerId, pin: ownerPin }],
    'POST /v1/auth/logout': () => ['/v1/auth/logout'],
    'GET /v1/me': () => ['/v1/me'],
    'POST /v1/shops': (shop) => ['/v1/shops', { ...newShop, shopId: shop.shopId }],
    'GET /v1/registers': (shop) => [`/v1/registers?shopId=${shop.shopId}`],
    'POST /v1/registers': (shop) => ['/v1/registers', { name: 'จุด', shopId: shop.shopId }],
    'PATCH /v1/registers/:id': (shop) => [
      `/v1/registers/${shop.registerId}`,
      { takesPayment: false },
    ],
    'POST /v1/devices/enrollment-codes': (shop) => [
      '/v1/devices/enrollment-codes',
      { registerId: shop.registerId },
    ],
    'POST /v1/devices/enroll': (shop) => [
      '/v1/devices/enroll',
      { registerId: shop.registerId, label: 'ก' },
    ],
    'POST /v1/devices/:id/revoke': (shop) => [`/v1/devices/${shop.deviceId}/revoke`],
    'GET /v1/device': (shop) => [`/v1/device?shopId=${shop.shopId}`],
    'GET /v1/staff': (shop) => [`/v1/staff?shopId=${shop.shopId}`],
    'POST /v1/staff': (shop) => ['/v1/staff', { name: 'ใหม่', pin: '4829', shopId: shop.shopId }],
    'GET /v1/shop/settings': (shop) => [`/v1/shop/settings?shop_id=${shop.shopId}`],
    'PATCH /v1/shop/settings': (shop) => [
      `/v1/shop/settings?shop_id=${shop.shopId}`,
      { discountCapBp: 0 },
    ],
    'GET /v1/shop/setup': (shop) => [`/v1/shop/setup?shop_id=${shop.shopId}`],
    'GET /v1/shop/promptpay': (shop) => [`/v1/shop/promptpay?shop_id=${shop.shopId}`],
    'PUT /v1/shop/promptpay': (shop) => [
      `/v1/shop/promptpay?shop_id=${shop.shopId}`,
      { promptpay: { id: '0812345678', accountName: 'ถูกแก้' } },
    ],
    'GET /v1/shop/name': (shop) => [`/v1/shop/name?shop_id=${shop.shopId}`],
    'PUT /v1/shop/name': (shop) => [`/v1/shop/name?shop_id=${shop.shopId}`, { name: 'ถูกแก้' }],
    'GET /v1/shop/tax-profile': (shop) => [`/v1/shop/tax-profile?shop_id=${shop.shopId}`],
    'PUT /v1/shop/tax-profile': (shop) => [
      `/v1/shop/tax-profile?shop_id=${shop.shopId}`,
      { taxId: '0000000000001' },
    ],
    'PATCH /v1/shop/vat-details': (shop) => [
      `/v1/shop/vat-details?shop_id=${shop.shopId}`,
      { address: 'ถูกแก้' },
    ],
    'PUT /v1/shop/vat-change': (shop) => [
      `/v1/shop/vat-change?shop_id=${shop.shopId}`,
      {
        effectiveFrom: tomorrow(),
        vat: {
          registered: true,
          legalName: 'บริษัท สมมติ จำกัด',
          taxId: '0000000000001',
          address: 'ที่อยู่สมมติ',
        },
      },
    ],
    'POST /v1/shop/vat-change/cancel': (shop) => [
      `/v1/shop/vat-change/cancel?shop_id=${shop.shopId}`,
      { effectiveFrom: tomorrow() },
    ],
    'GET /v1/shop/membership': (shop) => [`/v1/shop/membership?shop_id=${shop.shopId}`],
    'POST /v1/shop/membership/notices': (shop) => [
      '/v1/shop/membership/notices',
      { ...membershipNotice(shop.noticeId), shopId: shop.shopId },
    ],
    'POST /v1/shop/membership/notices/:id/cancel': (shop) => [
      `/v1/shop/membership/notices/${shop.noticeId}/cancel`,
    ],
    'GET /v1/legal': () => ['/v1/legal'],
    'GET /v1/shop/legal': (shop) => [`/v1/shop/legal?shop_id=${shop.shopId}`],
    'GET /v1/operator/legal-editions': () => ['/v1/operator/legal-editions'],
    // เลขฉบับที่ไม่มีจริง จึงไม่ประกาศลงฐานข้อมูลที่ไฟล์ทดสอบอื่นใช้ร่วม
    'POST /v1/operator/legal-editions': () => [
      '/v1/operator/legal-editions',
      {
        lastEdition: 999,
        effectiveOn: tomorrow(),
        terms: 'สมมติ',
        dataProcessing: 'สมมติ',
        privacy: 'สมมติ',
      },
    ],
    'GET /v1/operator/memberships': () => ['/v1/operator/memberships'],
    'GET /v1/operator/shops/:shopId': (shop) => [`/v1/operator/shops/${shop.shopId}`],
    'POST /v1/operator/shops/:shopId/notices/:id/confirm': (shop) => [
      `/v1/operator/shops/${shop.shopId}/notices/${shop.noticeId}/confirm`,
    ],
    'POST /v1/operator/shops/:shopId/notices/:id/reject': (shop) => [
      `/v1/operator/shops/${shop.shopId}/notices/${shop.noticeId}/reject`,
      { reason: 'ไม่พบเงิน' },
    ],
    'POST /v1/operator/shops/:shopId/payments': (shop) => [
      `/v1/operator/shops/${shop.shopId}/payments`,
      { id: randomUUID(), method: 'free', days: 1, note: 'ทดสอบ' },
    ],
    'POST /v1/operator/shops/:shopId/payments/:id/void': (shop) => [
      `/v1/operator/shops/${shop.shopId}/payments/${shop.paymentId}/void`,
      { reason: 'ทดสอบ' },
    ],
    'GET /v1/reports/sales': (shop) => [`/v1/reports/sales?period=today&shop_id=${shop.shopId}`],
    'GET /v1/reports/export': (shop) => [`/v1/reports/export?period=today&shop_id=${shop.shopId}`],
    'GET /v1/reports/shifts': (shop) => [`/v1/reports/shifts?period=today&shop_id=${shop.shopId}`],
    'GET /v1/reports/shifts/:id': (shop) => [`/v1/reports/shifts/${shop.shiftId}`],
    'GET /v1/audit-logs': (shop) => [
      `/v1/audit-logs?from=${today()}&shop_id=${shop.shopId}&staff_id=${shop.ownerId}`,
    ],
    'POST /v1/sync/push': (shop) => [
      '/v1/sync/push',
      { shopId: shop.shopId, deviceId: shop.deviceId, pendingCount: 0, operations: [] },
    ],
    'GET /v1/sync/pull': (shop) => [
      `/v1/sync/pull?from=0&shop_id=${shop.shopId}&device_id=${shop.deviceId}`,
    ],
    'GET /v1/sync/quarantine': (shop) => [
      `/v1/sync/quarantine?device_id=${shop.deviceId}&shop_id=${shop.shopId}`,
    ],
    'GET /v1/sync/quarantine/:id': (shop) => [`/v1/sync/quarantine/${shop.quarantineId}`],
    'POST /v1/sync/quarantine/:id/resolve': (shop) => [
      `/v1/sync/quarantine/${shop.quarantineId}/resolve`,
      { action: 'dismiss', reason: 'not_sold' },
    ],
    'POST /v1/sync/quarantine/accept-revoked': (shop) => [
      '/v1/sync/quarantine/accept-revoked',
      { deviceId: shop.deviceId, lastId: shop.quarantineId },
    ],
    'GET /v1/sync/stock': (shop) => [
      `/v1/sync/stock?shop_id=${shop.shopId}&device_id=${shop.deviceId}`,
    ],
    'GET /v1/orders': (shop) => [`/v1/orders?document_no=R01A-000001&shop_id=${shop.shopId}`],
    'GET /v1/products/:id/stock-movements': (shop) => [
      `/v1/products/${shop.productId}/stock-movements`,
    ],
    'POST /v1/stock-movements': (shop) => [
      '/v1/stock-movements',
      { id: randomUUID(), kind: 'receive', productId: shop.productId, qtyMilli: 1000 },
    ],
    'PATCH /v1/staff/:id': (shop) => [`/v1/staff/${shop.cashierId}`, { name: 'ถูกแก้' }],
    'GET /v1/catalog': (shop) => [`/v1/catalog?shopId=${shop.shopId}`],
    'GET /v1/products/:id': (shop) => [`/v1/products/${shop.productId}`],
    'POST /v1/products': (shop) => [
      '/v1/products',
      { id: randomUUID(), name: 'ใหม่', priceSatang: 100, categoryId: shop.categoryId },
    ],
    'POST /v1/product-imports': (shop) => [
      '/v1/product-imports',
      {
        id: randomUUID(),
        categories: [],
        products: [
          { id: randomUUID(), name: 'ใหม่', priceSatang: 100, categoryId: shop.categoryId },
        ],
      },
    ],
    'PATCH /v1/products/:id': (shop) => [
      `/v1/products/${shop.productId}`,
      { rev: 1, name: 'ถูกแก้' },
    ],
    'POST /v1/categories': () => ['/v1/categories', { id: randomUUID(), name: 'ใหม่' }],
    'PATCH /v1/categories/:id': (shop) => [
      `/v1/categories/${shop.categoryId}`,
      { rev: 1, name: 'ถูกแก้' },
    ],
    'PUT /v1/categories/order': (shop) => ['/v1/categories/order', { ids: [shop.categoryId] }],
    'GET /v1/modifier-groups/:id': (shop) => [`/v1/modifier-groups/${shop.modifierGroupId}`],
    'POST /v1/modifier-groups': () => ['/v1/modifier-groups', modifierGroup(randomUUID(), 'ใหม่')],
    'PATCH /v1/modifier-groups/:id': (shop) => {
      const { id, ...values } = modifierGroup(shop.modifierGroupId, 'ถูกแก้');
      return [`/v1/modifier-groups/${id}`, { rev: 1, ...values }];
    },
    'GET /v1/tables': (shop) => [`/v1/tables?shop_id=${shop.shopId}`],
    'POST /v1/tables': () => [
      '/v1/tables',
      { tables: [{ id: randomUUID(), name: `โต๊ะ ${randomUUID().slice(0, 8)}`, zone: null }] },
    ],
    'PATCH /v1/tables/:id': (shop) => [
      `/v1/tables/${shop.tableId}`,
      { rev: 1, name: 'ถูกแก้', zone: null },
    ],
    'PUT /v1/tables/order': (shop) => ['/v1/tables/order', { ids: [shop.tableId] }],
    'GET /v1/tickets': (shop) => [`/v1/tickets?since=0&shop_id=${shop.shopId}`],
    'POST /v1/tickets/:id/claim': (shop) => [
      `/v1/tickets/${shop.ticketId}/claim`,
      { since: 0, staffId: shop.ownerId, takeOver: null },
    ],
    'DELETE /v1/tickets/:id/claim': (shop) => [`/v1/tickets/${shop.ticketId}/claim`],
  };
  // Fastify เพิ่ม HEAD ให้ทุก GET และใช้ตัวตรวจสิทธิ์เดียวกัน
  const routes = () => app.apiRoutes.filter((route) => route.method !== 'HEAD');
  const call = (client: Client, key: string, target: Shop, headers?: Record<string, string>) => {
    const [url, payload] = requests[key]?.(target) ?? [''];
    return client.copy().send(key.split(' ')[0] ?? '', url, payload, headers);
  };

  it('ทุก API มีคำขอทดสอบ', () => {
    const keys = routes().map((route) => `${route.method} ${route.url}`);
    expect(keys.sort()).toEqual(Object.keys(requests).sort());
  });

  it('ใช้ข้อมูลของอีกร้านไม่ได้ ไม่ว่าด้วยตัวตนใด', async () => {
    const snapshot = () =>
      Promise.all(
        [
          ...[
            'staff',
            'registers',
            'devices',
            'audit_logs',
            'products',
            'categories',
            'product_barcodes',
            'dining_tables',
            'tickets',
            'ticket_items',
            'ticket_revs',
            'stock_movements',
            'subscription_notices',
            'subscription_payments',
            'entitlements',
            'shop_tax_profiles',
          ].map((table) => `${table} WHERE shop_id`),
          'shops WHERE id',
          'sync_quarantine WHERE shop_id',
        ].map((rows) => admin(`SELECT * FROM pos.${rows} = $1 ORDER BY 1, 2`, [other.shopId])),
      );
    const before = await snapshot();
    const secrets = [
      other.shopId,
      other.registerId,
      other.ownerId,
      other.cashierId,
      other.deviceId,
      other.productId,
      other.categoryId,
      other.modifierGroupId,
      other.tableId,
      other.ticketId,
      other.paymentId,
      other.shiftId,
      other.quarantineId,
      'ทีมงานลับ',
    ];
    // logout ไม่รับข้อมูลใด และ enroll จบ session จึงทำท้ายสุด
    const last = 'POST /v1/devices/enroll';
    const keys = Object.keys(requests).filter(
      (key) => key !== last && key !== 'POST /v1/auth/logout',
    );
    for (const client of Object.values(clients)) {
      for (const key of [...keys, last]) {
        const { body } = await call(client, key, other);
        for (const secret of secrets) expect(JSON.stringify(body), key).not.toContain(secret);
      }
    }
    expect(await snapshot()).toEqual(before);
    expect((await other.owner.get('/v1/staff')).status, 'อีกร้านยังใช้ได้').toBe(200);
  });

  it('จอแสดงอีกร้านอยู่ ทุก API ของเจ้าของและเครื่องขายไม่ทำอะไร', async () => {
    const shared = ['public', 'account', 'operator'];
    const inShop = routes().filter((route) => !shared.includes(route.access));
    expect(inShop.length).toBeGreaterThan(50);
    const signedIn = await clients.pin.post('/v1/auth/pin', {
      staffId: own.ownerId,
      pin: ownerPin,
    });
    expect(signedIn.status).toBe(200);
    const users = {
      device: [clients.pin],
      'device-any': [clients.pin],
      'device-or-owner': [clients.pin, clients.otp],
      owner: [clients.pin, clients.otp],
      'owner-otp': [clients.otp],
    };
    for (const { method, url, access } of inShop) {
      const key = `${method} ${url}`;
      for (const client of users[access as keyof typeof users]) {
        const reply = await call(client, key, own, { 'x-shown-shop-id': other.shopId });
        expect([reply.status, reply.body.code], key).toEqual([409, 'shop_changed']);
      }
      const nobody = await call(clients.nobody, key, own, { 'x-shown-shop-id': own.shopId });
      expect(nobody.status, `${key} รหัสร้านไม่ให้สิทธิ์ใด`).toBe(401);
    }
  });

  it('แต่ละตัวตนผ่านเฉพาะ API ที่ประกาศไว้', async () => {
    const allowed = {
      public: ['nobody', 'device', 'pin', 'otp', 'operator'],
      account: ['otp', 'operator'],
      device: ['device', 'pin'],
      'device-any': ['device', 'pin'],
      'device-or-owner': ['device', 'pin', 'otp', 'operator'],
      owner: ['pin', 'otp', 'operator'],
      'owner-otp': ['otp', 'operator'],
      operator: ['operator'],
    };
    const denied = ['owner_required', 'device_required', 'otp_required', 'operator_required'];
    // ถอดเครื่องทำท้ายสุด เพราะข้ออื่นต้องใช้เครื่องนี้
    const isRevoke = (route: { url: string }) => Number(route.url.endsWith('/revoke'));
    const order = routes()
      .filter((route) => route.access !== 'public')
      .sort((a, b) => isRevoke(a) - isRevoke(b));
    for (const { method, url, access } of order) {
      // การใส่ PIN จบ session เดิม จึงเปิดใหม่ก่อนทุกข้อ
      const signedIn = await clients.pin.post('/v1/auth/pin', {
        staffId: own.ownerId,
        pin: ownerPin,
      });
      expect(signedIn.status).toBe(200);
      for (const [who, client] of Object.entries({ ...clients, operator })) {
        const { body } = await call(client, `${method} ${url}`, own);
        const passed = !denied.includes(body.code);
        expect(passed, `${who} เรียก ${method} ${url} ได้ ${body.code ?? 'ผ่าน'}`).toBe(
          allowed[access].includes(who),
        );
      }
    }
  });
});

it('เบราว์เซอร์เปลี่ยนไปเข้าอีกร้าน แท็บของร้านเดิมบันทึกลงร้านใดไม่ได้', async () => {
  const first = await openShop();
  const second = await openShop();
  const save = (client: Client, shownShopId?: string) =>
    client.send(
      'POST',
      '/v1/products',
      { id: randomUUID(), name: 'ชาเย็น', priceSatang: 4500 },
      shownShopId === undefined ? {} : { 'x-shown-shop-id': shownShopId },
    );
  const products = (shopId: string) =>
    admin('SELECT id FROM pos.products WHERE shop_id = $1', [shopId]);

  // คุกกี้ของเบราว์เซอร์เป็นของร้านที่สองแล้ว
  expect((await save(second.owner, first.shopId)).body.code).toBe('shop_changed');
  expect([await products(first.shopId), await products(second.shopId)]).toEqual([[], []]);

  expect((await save(second.owner, second.shopId)).status).toBe(201);
  expect((await save(second.owner)).status, 'แอปรุ่นก่อนไม่แนบรหัสร้าน').toBe(201);

  const newcomer = new Client(app);
  await signIn(newcomer, newPhone());
  expect((await save(newcomer, first.shopId)).body.code, 'เบอร์ที่ยังไม่มีร้าน').toBe('shop_changed');
});

describe('บทบาทฐานข้อมูลของบัญชี', () => {
  it.each(['pos', 'pos_owner', 'pos_app', 'pos_billing'] as const)(
    'รับเฉพาะ pos_auth ไม่รับ %s',
    async (role) => {
      const database = createAuthDatabase(databaseUrl(role), () => {});
      await expect(database.ping()).rejects.toThrow('pos_auth');
      await database.close();
    },
  );

  it('ต่อฐานบัญชีไม่ได้แล้วระบบไม่พร้อมรับงาน', async () => {
    const broken = startApp({
      auth: createAuthDatabase(databaseUrl('pos_app'), () => {}),
    });
    expect((await broken.app.inject('/readyz')).statusCode).toBe(503);
    await broken.close();
  });

  it('ลบบัญชี session หรือ token ของเครื่องไม่ได้', async () => {
    const rows = await admin<{ name: string }>(
      `SELECT relname AS name FROM pg_class WHERE relnamespace = 'auth'::regnamespace
         AND relkind = 'r' AND has_table_privilege('pos_auth', oid, 'DELETE') ORDER BY 1`,
    );
    expect(rows.map((row) => row.name)).toEqual([
      'device_enrollments',
      'otp_challenges',
      'rate_limits',
    ]);
  });
});

it('ฐานข้อมูลและ log ไม่มีเบอร์ รหัส หรือ token ที่อ่านได้', async () => {
  const { owner, registerId, ownerId, phone } = await openShop();
  const otp = lastCode();
  const code = await newCode(owner, registerId);
  const device = new Client(app);
  await device.post('/v1/devices/enroll', { code, label: 'ก' });
  await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
  await owner.get(`/v1/staff?phone=${phone}`);
  const tokens = [...owner.cookies.values(), ...device.cookies.values()];
  expect(tokens).toHaveLength(4);

  const log = withoutRandomDigits(server.log.join(''));
  expect(log).toContain('/v1/auth/otp');
  const international = `+66${phone.slice(1)}`;
  for (const secret of [phone, international, `"${otp}"`, code, ownerPin, ...tokens]) {
    expect(log).not.toContain(secret);
  }
  const stored = await admin<{ row: string }>(
    `SELECT to_jsonb(t)::text AS row FROM auth.rate_limits t
     UNION ALL SELECT to_jsonb(t)::text FROM auth.sessions t
     UNION ALL SELECT to_jsonb(t)::text FROM auth.device_enrollments t
     UNION ALL SELECT to_jsonb(t)::text FROM auth.device_credentials t`,
  );
  const text = stored.map(({ row }) => row).join('');
  for (const secret of [phone, international, code, ...tokens]) expect(text).not.toContain(secret);
});

it('hash ของ PIN ใช้จำนวนรอบเต็มเสมอ', async () => {
  const { shopId } = await openShop();
  const rows = await admin<{ pin_hash: string }>(
    'SELECT pin_hash FROM pos.staff WHERE shop_id = $1',
    [shopId],
  );
  expect(rows[0]?.pin_hash).toMatch(/^pbkdf2-sha256\$600000\$/);
  expect(await verifyPin('4829', await hashPin('4829'))).toBe(true);
});
