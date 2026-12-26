import {
  operatorRecoveriesSchema,
  operatorRecoveryDetailSchema,
  recoveryStatusSchema,
} from '@pos/core';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Client, createHelpers, newPhone, newShop, ownerPin, startApp } from './account-client.ts';
import { queryAs } from './database.ts';

const server = startApp();
const { app, sms, operatorPhones, log } = server;
const { lastCode, signIn, openShop, newCode, enroll } = createHelpers(server);
afterAll(server.close);

const admin = <Row extends object>(sql: string, values: unknown[] = []) =>
  queryAs<Row & Record<string, unknown>>('pos', 'pos', sql, values);
const e164 = (phone: string) => `+66${phone.slice(1)}`;
const newPin = '739154';
const { idCardName } = newShop;

/** ข้ามเวลารอระหว่างรหัส แต่ไม่แตะเพดานอื่น */
const skipCooldown = () =>
  admin(`DELETE FROM auth.rate_limits WHERE expires_at <= now() + interval '1 minute'`);

let operator: Client;
let operatorPhone: string;
// ทีมงานคนใหม่ทุกข้อ เพราะรหัสอนุมัติมีเพดานต่อเบอร์
beforeEach(async () => {
  await skipCooldown();
  operator = new Client(app);
  operatorPhone = newPhone();
  operatorPhones.splice(0, 1, e164(operatorPhone));
  await signIn(operator, operatorPhone);
});

type Shop = Awaited<ReturnType<typeof openShop>> & { device: Client; deviceId: string };
async function openShopWithDevice(): Promise<Shop> {
  const shop = await openShop();
  return { ...shop, ...(await enroll(shop.owner, shop.registerId)) };
}
const signInAs = async (phone: string, client = new Client(app)) => {
  await skipCooldown();
  expect((await signIn(client, phone)).status).toBe(200);
  return client;
};
const shopOf = async (client: Client) => (await client.get('/v1/me')).body.owner?.shop?.id ?? null;
const smsTo = (phone: string) => sms.filter((message) => message.phone === e164(phone));
const current = async (client: Client) =>
  recoveryStatusSchema.parse((await client.get('/v1/recoveries/current')).body);

/** ขอรหัสไปเบอร์ใหม่ */
async function recoveryCodes(device: Client, phone: string) {
  await skipCooldown();
  const { status, body } = await device.post('/v1/recoveries/code', { phone });
  expect(status, JSON.stringify(body)).toBe(200);
  // ไม่ใช้ข้อความล่าสุด เพราะแจ้งทีมงานและเจ้าของก็ใช้ช่องเดียวกัน
  return {
    challengeId: body.challengeId as string,
    code: /\d{6}/.exec(smsTo(phone).at(-1)?.text ?? '')?.[0] ?? '',
  };
}
const open = async (device: Client, phone: string) =>
  device.post('/v1/recoveries', await recoveryCodes(device, phone));
async function openOk(device: Client, phone = newPhone()) {
  const { status, body } = await open(device, phone);
  expect(status, JSON.stringify(body)).toBe(201);
  const { mine } = recoveryStatusSchema.parse(body);
  if (!mine) throw new Error('ไม่พบคำขอที่เพิ่งเปิด');
  return { id: mine.id, code: mine.code ?? '', phone };
}

async function approval() {
  await skipCooldown();
  const { body } = await operator.post('/v1/operator/recoveries/approval-code');
  return { challengeId: body.challengeId as string, code: lastCode() };
}
const passed = { live: true, faceMatches: true, name: idCardName };
const operate = (id: string, step: string, payload: object) =>
  operator.post(`/v1/operator/recoveries/${id}/${step}`, payload);
const check = (id: string, code: string, change: object = {}) =>
  operate(id, 'check', { code, ...passed, ...change });
const approve = async (id: string) => operate(id, 'approve', await approval());
const settle = async (id: string, result: object) =>
  operate(id, 'settle', { ...(await approval()), ...result });
async function approveOk({ id, code }: { id: string; code: string }) {
  expect((await check(id, code)).status).toBe(200);
  const reply = await approve(id);
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return operatorRecoveryDetailSchema.parse(reply.body);
}
/** เลื่อนให้ครบกำหนดรอ */
const endWait = (id: string) =>
  admin(
    `UPDATE auth.owner_recoveries SET opened_at = opened_at - interval '7 days',
       approved_at = approved_at - interval '7 days', effective_at = now() WHERE id = $1`,
    [id],
  );
const complete = (client: Client, change: object = {}) =>
  client.post('/v1/recoveries/complete', { pin: newPin, ...change });
const objectTo = (owner: Client, id: string) => owner.post(`/v1/recoveries/${id}/object`);
const statusOf = async (id: string) =>
  (await operator.get(`/v1/operator/recoveries/${id}`)).body.status;
const outcomeOf = async (id: string) =>
  (
    await admin<{ outcome: string | null }>(
      'SELECT outcome FROM auth.owner_recoveries WHERE id = $1',
      [id],
    )
  )[0]?.outcome;

async function changePhone(owner: Client, to: string) {
  await skipCooldown();
  const { body: first } = await owner.post('/v1/owner-phone/current-code');
  const { body: second } = await owner.post('/v1/owner-phone/new-code', {
    challengeId: first.challengeId,
    code: lastCode(),
    phone: to,
  });
  return owner.post('/v1/owner-phone/change', {
    currentChallengeId: first.challengeId,
    challengeId: second.challengeId,
    code: lastCode(),
  });
}
/** พ้นช่วงที่เบอร์เดิมเอาเบอร์กลับได้ */
const endRestore = (phone: string) =>
  admin(
    `UPDATE auth.phone_changes SET changed_at = now() - interval '8 days',
       restorable_until = now() - interval '1 day' WHERE old_phone_e164 = $1`,
    [e164(phone)],
  );
const setName = async (owner: Client, name: string, daysAgo = 0) => {
  expect((await owner.put('/v1/owner-id-card-name', { name })).status).toBe(200);
  await admin(
    `UPDATE auth.id_card_names SET recorded_at = now() - make_interval(days => $2) WHERE name = $1`,
    [name, daysAgo],
  );
};

describe('กู้ร้านจากเครื่องขาย', () => {
  it('ทำครบทุกขั้นแล้วได้ร้านเดิมด้วยเบอร์ใหม่ และทุกอย่างในร้านอยู่ครบ', async () => {
    const shop = await openShopWithDevice();
    const { phone, owner, device, shopId, ownerId } = shop;
    const snapshot = () =>
      Promise.all(
        ['shops t WHERE id', 'staff t WHERE shop_id', 'devices t WHERE shop_id'].map((rows) =>
          admin(
            `SELECT to_jsonb(t) - 'last_seen_at' - 'pin_hash' - 'rev' AS row FROM pos.${rows} = $1`,
            [shopId],
          ),
        ),
      );
    const before = await snapshot();
    const request = await openOk(device);
    expect(request.code).toMatch(/^\d{8}$/);
    expect(smsTo(phone).at(-1)?.text).toContain(request.phone.slice(-4));
    expect(smsTo(operatorPhone).at(-1)?.text).toContain('คำขอกู้ร้าน');

    const listed = operatorRecoveriesSchema.parse(
      (await operator.get('/v1/operator/recoveries')).body,
    );
    expect(listed.recoveries.find(({ id }) => id === request.id)).toMatchObject({
      shop: { id: shopId, name: newShop.name },
      newPhone: e164(request.phone),
      hasDevice: true,
      status: 'review',
    });
    const detail = await approveOk(request);
    expect(detail.status).toBe('waiting');
    expect(detail.device?.label).toBe('แท็บเล็ตสมมติ');
    const wait = Date.parse(detail.effectiveAt ?? '') - Date.now();
    expect(wait / 86_400_000).toBeCloseTo(7, 2);
    expect(smsTo(phone).at(-1)?.text).toContain('คัดค้านก่อนเวลานั้น');
    expect((await device.get('/v1/device')).status, 'ระหว่างรอยังขายได้').toBe(200);
    expect((await current(owner)).notices).toMatchObject([{ id: request.id, canObject: true }]);

    const claimant = await signInAs(request.phone);
    expect((await current(claimant)).mine).toMatchObject({
      status: 'waiting',
      code: null,
      canComplete: false,
    });
    expect((await complete(claimant)).body.code).toBe('recovery_not_ready');
    await endWait(request.id);
    expect((await current(claimant)).mine).toMatchObject({ status: 'ready', canComplete: true });
    expect((await complete(claimant)).status).toBe(200);

    expect(await shopOf(claimant)).toBe(shopId);
    expect(await snapshot()).toEqual(before);
    expect((await owner.get('/v1/staff')).status, 'session เดิมจบ').toBe(401);
    expect((await device.get('/v1/device')).status, 'เครื่องขายใช้ต่อได้').toBe(200);
    const pin = (value: string) => device.post('/v1/auth/pin', { staffId: ownerId, pin: value });
    expect((await pin(ownerPin)).body.code).toBe('pin_wrong');
    expect((await pin(newPin)).status).toBe(200);
    expect(await shopOf(await signInAs(phone)), 'เบอร์เดิมไม่ได้ร้านแล้ว').toBeNull();
    expect(smsTo(phone).some(({ text }) => text.includes('เข้าร้านไม่ได้อีก'))).toBe(true);
    expect(await current(claimant)).toEqual({ mine: null, notices: [] });
    const actions = await admin<{ action: string }>(
      `SELECT action FROM pos.audit_logs WHERE shop_id = $1 AND action LIKE 'owner.%' ORDER BY id`,
      [shopId],
    );
    expect(actions.map(({ action }) => action)).toEqual([
      'owner.open_recovery',
      'owner.approve_recovery',
      'owner.complete_recovery',
    ]);
  });

  it('รับร้านบนเครื่องขายได้ด้วยรหัสของเบอร์ใหม่', async () => {
    const { device, shopId, ownerId } = await openShopWithDevice();
    const request = await openOk(device);
    await approveOk(request);
    await endWait(request.id);
    expect((await complete(device)).body.code, 'ไม่มีรหัส').toBe('recovery_not_ready');
    const other = await recoveryCodes(device, newPhone());
    expect((await complete(device, { proof: other })).body.code, 'รหัสของเบอร์อื่น').toBe(
      'recovery_not_ready',
    );
    const proof = await recoveryCodes(device, request.phone);
    const wrong = { ...proof, code: proof.code === '000000' ? '111111' : '000000' };
    expect((await complete(device, { proof: wrong })).body.code).toBe('otp_wrong');
    expect((await complete(device, { proof })).status).toBe(200);
    expect(await shopOf(device)).toBe(shopId);
    expect(device.cookies.has('known')).toBe(false);
    const reply = await device.post('/v1/auth/pin', { staffId: ownerId, pin: newPin });
    expect(reply.status).toBe(200);
  });

  it('บนเครื่องขายรับได้เฉพาะร้านของเครื่องนั้น', async () => {
    const { device, owner, shopId } = await openShopWithDevice();
    const other = await openShopWithDevice();
    const request = await openOk(device);
    await approveOk(request);
    await endWait(request.id);
    const proof = await recoveryCodes(other.device, request.phone);
    expect((await complete(other.device, { proof })).body.code).toBe('recovery_not_ready');
    expect(await shopOf(owner)).toBe(shopId);
  });

  it('ขาดข้อใดข้อหนึ่ง ร้านไม่เปลี่ยนมือ', async () => {
    const { device, shopId, owner } = await openShopWithDevice();
    const request = await openOk(device);
    const claimant = await signInAs(request.phone);
    expect((await approve(request.id)).body.code, 'ยังไม่ตรวจ').toBe('check_required');
    const wrongCode = request.code === '00000000' ? '11111111' : '00000000';
    expect((await check(request.id, wrongCode)).body.code).toBe('recovery_code_wrong');
    expect((await check(request.id, request.code, { name: 'อื่น ตัวอย่าง' })).body.code).toBe(
      'name_mismatch',
    );
    expect((await check(request.id, request.code, { live: false })).status).toBe(400);
    expect((await check(request.id, request.code, { faceMatches: false })).status).toBe(400);
    expect((await check(request.id, request.code)).status).toBe(200);
    expect((await operate(request.id, 'approve', {})).status, 'ไม่มีรหัส SMS').toBe(400);
    expect((await complete(claimant)).body.code, 'ยังไม่อนุมัติ').toBe('recovery_not_ready');
    expect((await approve(request.id)).status).toBe(200);
    expect((await complete(claimant)).body.code, 'ยังไม่ครบกำหนด').toBe('recovery_not_ready');
    await endWait(request.id);
    const stranger = await signInAs(newPhone());
    expect((await complete(stranger)).body.code, 'เบอร์อื่น').toBe('recovery_not_ready');
    expect((await complete(new Client(app))).body.code).toBe('recovery_not_ready');
    expect(await shopOf(owner)).toBe(shopId);
  });

  it('ตรวจผิดได้ 5 ครั้งต่อคำขอ และคำตอบไม่บอกชื่อที่บันทึกไว้', async () => {
    const { device } = await openShopWithDevice();
    const { id, code } = await openOk(device);
    for (let attempt = 0; attempt < 5; attempt++) {
      const { body } = await check(id, code, { name: `คนที่${attempt} ตัวอย่าง` });
      expect(body.code).toBe('name_mismatch');
      expect(JSON.stringify(body)).not.toContain('สมมติ');
    }
    expect((await check(id, code)).body.code).toBe('check_limit');
    const { body } = await operator.get(`/v1/operator/recoveries/${id}`);
    expect(body).toMatchObject({ attemptsLeft: 0, isChecked: false });
    expect(JSON.stringify(body)).not.toContain('สมมติ ตัวอย่าง');
  });

  it('รหัสอนุมัติใช้ได้ครั้งเดียว', async () => {
    const first = await openOk((await openShopWithDevice()).device);
    const second = await openOk((await openShopWithDevice()).device);
    await check(first.id, first.code);
    await check(second.id, second.code);
    const codes = await approval();
    expect((await operate(first.id, 'approve', codes)).status).toBe(200);
    expect((await operate(second.id, 'approve', codes)).body.code).toBe('otp_expired');
    expect(await statusOf(second.id)).toBe('checked');
  });
});

describe('เครื่องที่เปิดคำขอได้', () => {
  it('เครื่องที่ถูกถอดไม่เกิน 30 วันเปิดได้ แต่ไม่เห็นคำขอของคนอื่น', async () => {
    const shop = await openShopWithDevice();
    const { device: active } = await enroll(
      shop.owner,
      (await shop.owner.post('/v1/registers', { name: 'จุดสอง' })).body.id,
    );
    await shop.owner.post(`/v1/devices/${shop.deviceId}/revoke`);
    const request = await openOk(shop.device);
    const seen = await current(shop.device);
    expect(seen.mine?.code).toBe(request.code);
    expect(seen.notices).toEqual([]);
    expect((await current(active)).notices).toMatchObject([{ id: request.id }]);
    expect((await current(active)).mine).toBeNull();
    expect((await shop.device.get('/v1/device')).status).toBe(401);
    expect((await shop.device.get('/v1/catalog')).status).toBe(401);
    await approveOk(request);
    await endWait(request.id);
    const claimant = await signInAs(request.phone);
    expect((await complete(claimant)).status).toBe(200);
    expect(await shopOf(claimant)).toBe(shop.shopId);
  });

  it('เครื่องที่ถูกถอดนานกว่านั้นและเครื่องที่ไม่เคยจับคู่เปิดไม่ได้', async () => {
    const { owner, device, deviceId } = await openShopWithDevice();
    await owner.post(`/v1/devices/${deviceId}/revoke`);
    await admin(`UPDATE pos.devices SET revoked_at = now() - interval '31 days' WHERE id = $1`, [
      deviceId,
    ]);
    const phone = newPhone();
    expect((await device.post('/v1/recoveries/code', { phone })).body.code).toBe('device_too_old');
    const nobody = new Client(app);
    expect((await nobody.post('/v1/recoveries/code', { phone })).status).toBe(401);
  });

  it('เบอร์ใหม่ที่เป็นของร้านอื่นใช้ไม่ได้ และบอกหลังยืนยันรหัสเท่านั้น', async () => {
    const { device, phone } = await openShopWithDevice();
    const other = await openShop();
    const codes = await recoveryCodes(device, other.phone);
    expect((await device.post('/v1/recoveries', codes)).body.code).toBe('phone_taken');
    const moved = newPhone();
    expect((await changePhone(other.owner, moved)).status).toBe(200);
    expect((await open(device, other.phone)).body.code, 'เบอร์ที่กันไว้').toBe('phone_taken');
    expect((await open(device, phone)).body.code).toBe('same_phone');
  });

  it('เบอร์ที่มีร้านระหว่างรอ รับร้านคืนไม่ได้ และร้านทั้งสองอยู่เหมือนเดิม', async () => {
    const { device, owner, shopId } = await openShopWithDevice();
    const request = await openOk(device);
    await approveOk(request);
    const claimant = await signInAs(request.phone);
    const created = await claimant.post('/v1/shops', newShop);
    await endWait(request.id);
    expect((await complete(claimant)).status).toBe(409);
    const proof = await recoveryCodes(device, request.phone);
    expect((await complete(device, { proof })).body.code).toBe('phone_taken');
    expect(await shopOf(owner)).toBe(shopId);
    expect(await shopOf(claimant)).toBe(created.body.id);
  });

  it('เครื่องหนึ่งมีได้คำขอเดียว และเปิดได้ 3 ครั้งใน 30 วัน', async () => {
    const { device, phone } = await openShopWithDevice();
    for (let round = 0; round < 3; round++) {
      await openOk(device);
      if (!round) expect((await open(device, newPhone())).body.code).toBe('recovery_open');
      const cancelled = await device.post('/v1/recoveries/cancel');
      expect(cancelled.body).toEqual({ mine: null, notices: [] });
    }
    expect((await open(device, newPhone())).body.code).toBe('recovery_limit');
    const warnings = smsTo(phone).filter(({ text }) => text.includes('มีคนขอย้ายร้าน'));
    expect(warnings, 'แจ้งเบอร์ปัจจุบันวันละครั้ง').toHaveLength(1);
  });

  it('เปิดคำขอได้แม้โควตารหัสเข้าใช้ของเบอร์ร้านหมด', async () => {
    const { owner, device, deviceId, phone } = await openShopWithDevice();
    await owner.post(`/v1/devices/${deviceId}/revoke`);
    let blocked = false;
    for (let round = 0; round < 12 && !blocked; round++) {
      await skipCooldown();
      blocked = (await device.post('/v1/auth/otp', { phone })).status === 429;
    }
    expect(blocked).toBe(true);
    await openOk(device);
  });

  it('คนขายยกเลิกคำขอที่อนุมัติแล้วไม่ได้ แต่ผู้ขอยกเลิกได้', async () => {
    const { device } = await openShopWithDevice();
    const request = await openOk(device);
    await approveOk(request);
    expect((await device.post('/v1/recoveries/cancel')).body.code).toBe('new_phone_required');
    const claimant = await signInAs(request.phone);
    expect((await claimant.post('/v1/recoveries/cancel')).status).toBe(200);
    expect(await outcomeOf(request.id)).toBe('cancelled');
  });
});

describe('ชื่อตามบัตร', () => {
  it('เจ้าของที่ยืนยันด้วย SMS แก้ได้ คนที่มี PIN เห็นแค่บางส่วน และประวัติไม่เก็บชื่อ', async () => {
    const { owner, device, shopId, ownerId } = await openShopWithDevice();
    const path = '/v1/owner-id-card-name';
    expect((await owner.get(path)).body).toEqual({ name: idCardName });
    await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
    const { body } = await device.get(path);
    expect(body.name).not.toContain('ตัวอย่าง');
    expect((await device.put(path, { name: 'อื่น ตัวอย่าง' })).body.code).toBe('otp_required');
    expect((await owner.put(path, { name: 'ชื่อเดียว' })).status).toBe(400);
    for (let round = 0; round < 2; round++) {
      expect((await owner.put(path, { name: 'ใหม่ ตัวอย่าง' })).body.name).toBe('ใหม่ ตัวอย่าง');
    }
    const rows = await admin(
      `SELECT before, after FROM pos.audit_logs
       WHERE shop_id = $1 AND action = 'owner.update_id_card_name'`,
      [shopId],
    );
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain('ตัวอย่าง');
  });

  it('ชื่อที่บันทึกไม่ถึง 30 วันก่อนเปิดคำขอใช้เทียบไม่ได้ ชื่อตอนสมัครใช้ได้เสมอ', async () => {
    const { owner, device } = await openShopWithDevice();
    await setName(owner, 'เพิ่งแก้ ตัวอย่าง', 29);
    const { id, code } = await openOk(device);
    expect((await check(id, code, { name: 'เพิ่งแก้ ตัวอย่าง' })).body.code).toBe('name_mismatch');
    expect((await check(id, code)).status).toBe(200);
  });

  it('ชื่อที่บันทึกมาเกิน 30 วันใช้เทียบได้', async () => {
    const { owner, device } = await openShopWithDevice();
    await setName(owner, 'แก้นานแล้ว ตัวอย่าง', 31);
    const { id, code } = await openOk(device);
    expect((await check(id, code, { name: 'แก้นานแล้ว ตัวอย่าง' })).status).toBe(200);
  });
});

describe('คัดค้าน', () => {
  it('เบอร์ปัจจุบันคัดค้านด้วย SMS ได้ครั้งเดียว และคำขอไม่มีผลจนกว่าจะตัดสิน', async () => {
    const { owner, device, ownerId } = await openShopWithDevice();
    const request = await openOk(device);
    await approveOk(request);
    await device.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
    expect((await objectTo(device, request.id)).body.code).toBe('otp_required');
    const stranger = await openShop();
    expect((await objectTo(stranger.owner, request.id)).body.code).toBe('recovery_closed');
    expect((await objectTo(owner, request.id)).body.notices).toMatchObject([
      { status: 'objected', canObject: false },
    ]);
    expect((await objectTo(owner, request.id)).status, 'กดซ้ำได้ผลเดิม').toBe(200);
    await endWait(request.id);
    const claimant = await signInAs(request.phone);
    expect((await complete(claimant)).body.code).toBe('recovery_not_ready');
    const early = await settle(request.id, { result: 'absent', reason: 'ไม่รับสาย' });
    expect(early.body.code).toBe('too_early');
    await admin(
      `UPDATE auth.owner_recoveries SET objected_at = now() - interval '3 days' WHERE id = $1`,
      [request.id],
    );
    const settled = await settle(request.id, { result: 'absent', reason: 'ไม่รับสาย' });
    expect(settled.body).toEqual({ status: 'continued' });
    expect((await objectTo(owner, request.id)).status).toBe(200);
    expect(await statusOf(request.id), 'คัดค้านซ้ำไม่มีผล').toBe('ready');
    expect((await complete(claimant)).status).toBe(200);
  });

  it('ผู้คัดค้านที่ชื่อตรงกับชื่อที่บันทึกก่อนได้ร้าน', async () => {
    const { owner, device, shopId } = await openShopWithDevice();
    await setName(owner, 'คนหลัง ตัวอย่าง', 40);
    await admin(
      `UPDATE auth.id_card_names SET recorded_at = now() - interval '90 days' WHERE name = $1
         AND account_id = (SELECT account_id FROM auth.memberships WHERE shop_id = $2)`,
      [idCardName, shopId],
    );
    const request = await openOk(device);
    await check(request.id, request.code, { name: 'คนหลัง ตัวอย่าง' });
    expect((await approve(request.id)).status).toBe(200);
    await objectTo(owner, request.id);
    const { body } = await operator.get(`/v1/operator/recoveries/${request.id}`);
    expect(body).toMatchObject({ status: 'objected', isChecked: true });
    const reply = await settle(request.id, { result: 'passed', ...passed });
    expect(reply.body).toEqual({ status: 'rejected' });
    expect(await outcomeOf(request.id)).toBe('rejected');
    expect(await shopOf(owner)).toBe(shopId);
    expect((await current(device)).mine).toMatchObject({ status: 'rejected', code: null });
  });

  it('ผู้ขอที่ชื่อบันทึกก่อนได้ร้าน และชื่ออื่นใช้ไม่ได้อีกหลังกู้สำเร็จ', async () => {
    const { owner, phone, device, deviceId, registerId, shopId } = await openShopWithDevice();
    const later = 'คนหลัง ตัวอย่าง';
    await admin(
      `UPDATE auth.id_card_names SET recorded_at = now() - interval '90 days'
       WHERE account_id = (SELECT account_id FROM auth.memberships WHERE shop_id = $1)`,
      [shopId],
    );
    const moved = newPhone();
    expect((await changePhone(owner, moved)).status).toBe(200);
    await endRestore(phone);
    await setName(owner, later, 40);
    await owner.post(`/v1/devices/${deviceId}/revoke`);
    const { device: second } = await enroll(owner, registerId);

    const request = await openOk(device);
    await approveOk(request);
    await objectTo(owner, request.id);
    const typo = await settle(request.id, { ...passed, result: 'passed', name: 'ผิด ตัวอย่าง' });
    expect(typo.body.code).toBe('name_mismatch');
    const reply = await settle(request.id, { ...passed, result: 'passed', name: later });
    expect(reply.body).toEqual({ status: 'continued' });
    await endWait(request.id);
    const claimant = await signInAs(request.phone);
    expect((await complete(claimant)).status).toBe(200);
    expect(await shopOf(claimant)).toBe(shopId);

    const again = await openOk(second);
    expect((await check(again.id, again.code, { name: later })).body.code).toBe('name_mismatch');
    expect((await check(again.id, again.code)).status).toBe(200);
  });

  /** ชื่อตอนสมัครเก่าสุด แล้วมีชื่อที่เพิ่มทีหลังซึ่งใช้เทียบได้แล้ว */
  const later = 'คนหลัง ตัวอย่าง';
  async function openTwoNames() {
    const shop = await openShopWithDevice();
    await admin(
      `UPDATE auth.id_card_names SET recorded_at = now() - interval '90 days'
       WHERE account_id = (SELECT account_id FROM auth.memberships WHERE shop_id = $1)`,
      [shop.shopId],
    );
    await setName(shop.owner, later, 40);
    const { body } = await shop.owner.post('/v1/registers', { name: 'จุดสอง' });
    return { ...shop, second: (await enroll(shop.owner, body.id)).device };
  }

  it('กู้ด้วยชื่อที่บันทึกทีหลังแล้ว ชื่อตอนสมัครยังกู้ร้านได้', async () => {
    const { device, second, shopId } = await openTwoNames();
    const first = await openOk(second);
    await check(first.id, first.code, { name: later });
    expect((await approve(first.id)).status).toBe(200);
    await endWait(first.id);
    expect((await complete(await signInAs(first.phone))).status).toBe(200);
    const request = await openOk(device);
    await approveOk(request);
    await endWait(request.id);
    const claimant = await signInAs(request.phone);
    expect((await complete(claimant)).status).toBe(200);
    expect(await shopOf(claimant)).toBe(shopId);
  });

  it('คำขอที่ชื่อบันทึกก่อนชนะคำขอที่อนุมัติไว้แล้ว', async () => {
    const { device, second } = await openTwoNames();
    const first = await openOk(second);
    await check(first.id, first.code, { name: later });
    expect((await approve(first.id)).status).toBe(200);
    await endWait(first.id);
    const request = await openOk(device);
    await check(request.id, request.code);
    const claimant = await signInAs(first.phone);
    expect((await complete(claimant)).body.code).toBe('recovery_contested');
    expect((await approve(request.id)).status).toBe(200);
    expect(await outcomeOf(first.id)).toBe('rejected');
    expect((await complete(claimant)).body.code).toBe('recovery_not_ready');
    expect(await statusOf(request.id)).toBe('waiting');
  });

  it('เบอร์เดิมเอาเบอร์กลับระหว่างรอ นับเป็นการคัดค้าน แม้เคยตัดสินไปแล้ว', async () => {
    const { owner, phone, device, shopId } = await openShopWithDevice();
    expect((await changePhone(owner, newPhone())).status).toBe(200);
    const request = await openOk(device);
    await approveOk(request);
    await objectTo(owner, request.id);
    await settle(request.id, { result: 'failed', reason: 'หน้าไม่ตรง' });
    expect(await statusOf(request.id)).toBe('waiting');
    await skipCooldown();
    const restored = new Client(app);
    const { body } = await restored.post('/v1/auth/otp', { phone });
    const reply = await restored.post('/v1/auth/phone-restore', {
      challengeId: body.challengeId,
      code: lastCode(),
    });
    expect(reply.status).toBe(200);
    expect(await shopOf(restored)).toBe(shopId);
    expect(await statusOf(request.id)).toBe('objected');
  });

  it('กู้สำเร็จแล้วเบอร์เดิมเอาเบอร์กลับไม่ได้อีก', async () => {
    const { owner, phone, device } = await openShopWithDevice();
    expect((await changePhone(owner, newPhone())).status).toBe(200);
    const request = await openOk(device);
    await approveOk(request);
    await endWait(request.id);
    expect((await complete(await signInAs(request.phone))).status).toBe(200);
    const old = await signInAs(phone);
    expect(await shopOf(old)).toBeNull();
  });
});

describe('ระหว่างรอมีผล', () => {
  it('หยุดเฉพาะเรื่องที่ใช้ยึดร้าน และทำได้ตามเดิมเมื่อคำขอจบ', async () => {
    const { owner, device, deviceId, registerId, ownerId } = await openShopWithDevice();
    const code = await newCode(owner, registerId);
    const request = await openOk(device);
    const frozen: [string, () => ReturnType<Client['post']>][] = [
      ['เพิ่มจุดคิดเงิน', () => owner.post('/v1/registers', { name: 'จุด' })],
      ['รหัสจับคู่', () => owner.post('/v1/devices/enrollment-codes', { registerId })],
      ['จับคู่', () => new Client(app).post('/v1/devices/enroll', { code, label: 'ก' })],
      ['ถอดเครื่อง', () => owner.post(`/v1/devices/${deviceId}/revoke`)],
      ['PIN เจ้าของ', () => owner.patch(`/v1/staff/${ownerId}`, { pin: '518273' })],
      ['ชื่อตามบัตร', () => owner.put('/v1/owner-id-card-name', { name: 'ใหม่ ตัวอย่าง' })],
      ['พร้อมเพย์', () => owner.put('/v1/shop/promptpay', { promptpay: null })],
      ['เบอร์', () => changePhone(owner, newPhone())],
    ];
    await approveOk(request);
    for (const [what, call] of frozen) {
      expect((await call()).body.code, what).toBe('owner_recovering');
    }
    const cashier = await owner.post('/v1/staff', { name: 'คนขาย', pin: '4829' });
    expect(cashier.status, 'งานประจำวันทำได้').toBe(201);
    expect((await owner.patch(`/v1/staff/${ownerId}`, { name: 'ชื่อใหม่' })).status).toBe(200);
    await operate(request.id, 'reject', { reason: 'สมมติ' });
    expect((await frozen[0]?.[1]())?.status).toBe(201);
  });

  it('ร้านหนึ่งมีหลายคำขอได้ แต่อนุมัติค้างได้คำขอเดียว และจบพร้อมกัน', async () => {
    const shop = await openShopWithDevice();
    const { body } = await shop.owner.post('/v1/registers', { name: 'จุดสอง' });
    const { device: second } = await enroll(shop.owner, body.id);
    const first = await openOk(second);
    const real = await openOk(shop.device);
    await approveOk(real);
    await check(first.id, first.code);
    expect((await approve(first.id)).body.code).toBe('other_approved');
    await endWait(real.id);
    expect((await complete(await signInAs(real.phone))).status).toBe(200);
    expect(await outcomeOf(first.id)).toBe('replaced');
  });

  it('คำขอที่ไม่มีใครทำต่อหมดอายุ', async () => {
    const { device } = await openShopWithDevice();
    const { id } = await openOk(device);
    await admin(
      `UPDATE auth.owner_recoveries SET opened_at = now() - interval '15 days' WHERE id = $1`,
      [id],
    );
    expect(await current(device)).toEqual({ mine: null, notices: [] });
    expect((await operator.get(`/v1/operator/recoveries/${id}`)).body.code).toBe('recovery_closed');
    const request = await openOk(device);
    await approveOk(request);
    await admin(
      `UPDATE auth.owner_recoveries SET effective_at = now() - interval '15 days' WHERE id = $1`,
      [request.id],
    );
    expect((await complete(await signInAs(request.phone))).body.code).toBe('recovery_not_ready');
  });
});

describe('เครื่องหายด้วย', () => {
  const evidence = ['สมมติหนึ่ง', 'สมมติสอง'];

  it('ทีมงานผูกร้าน ตรวจเหมือนกัน และรอ 14 วัน', async () => {
    const { shopId, phone, owner } = await openShop();
    const newOwnerPhone = newPhone();
    const claimant = await signInAs(newOwnerPhone);
    const opened = await claimant.post('/v1/recoveries/without-device');
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const { mine } = recoveryStatusSchema.parse(opened.body);
    const id = mine?.id ?? '';
    const code = mine?.code ?? '';
    expect(smsTo(phone).at(-1)?.text).not.toContain('ขอย้ายร้าน');
    expect((await check(id, code)).body.code).toBe('shop_required');
    const link = (change: object = {}) =>
      operate(id, 'link', { shopId, reason: 'เครื่องหาย', evidence, ...change });
    expect((await link({ evidence: ['อย่างเดียว'] })).status).toBe(400);
    expect((await link()).body.evidence).toEqual(evidence);
    expect((await link()).status, 'กดซ้ำได้ผลเดิม').toBe(200);
    const other = await openShop();
    expect((await link({ shopId: other.shopId })).body.code).toBe('already_linked');
    expect(smsTo(phone).at(-1)?.text).toContain('ขอย้ายร้าน');
    expect((await current(owner)).notices).toMatchObject([{ id }]);
    const detail = await approveOk({ id, code });
    const wait = Date.parse(detail.effectiveAt ?? '') - Date.now();
    expect(wait / 86_400_000).toBeCloseTo(14, 2);
    await endWait(id);
    expect((await complete(claimant)).status).toBe(200);
    expect(await shopOf(claimant)).toBe(shopId);
  });

  it('เจ้าของที่มีร้านแล้วเปิดไม่ได้', async () => {
    const { owner } = await openShop();
    expect((await owner.post('/v1/recoveries/without-device')).body.code).toBe('phone_taken');
  });
});

describe('ความปลอดภัยและการกดซ้ำ', () => {
  it('รับร้านและคัดค้านพร้อมกันได้ผลเดียว และรับร้านซ้ำไม่เปลี่ยนอะไร', async () => {
    for (let round = 0; round < 4; round++) {
      const { owner, device, shopId } = await openShopWithDevice();
      const request = await openOk(device);
      await approveOk(request);
      await endWait(request.id);
      const claimant = await signInAs(request.phone);
      const [done, twice, objected] = await Promise.all([
        complete(claimant.copy()),
        complete(claimant.copy()),
        objectTo(owner, request.id),
      ]);
      const wins = [done, twice].filter(({ status }) => status === 200).length;
      expect([done.status, twice.status, objected.status].every((status) => status < 500)).toBe(
        true,
      );
      const outcome = await outcomeOf(request.id);
      expect(wins).toBe(outcome === 'completed' ? 1 : 0);
      if (!wins) expect(await statusOf(request.id)).toBe('objected');
      const holder = await signInAs(request.phone);
      expect(await shopOf(holder)).toBe(wins ? shopId : null);
    }
  });

  it('รับร้านพร้อมกับใส่ PIN ได้ และ session จาก PIN เดิมไม่เหลือ', async () => {
    for (let round = 0; round < 4; round++) {
      const { device, ownerId } = await openShopWithDevice();
      const request = await openOk(device);
      await approveOk(request);
      await endWait(request.id);
      const claimant = await signInAs(request.phone);
      const tills = Array.from({ length: 4 }, () => device.copy());
      const [done, ...pins] = await Promise.all([
        complete(claimant),
        ...tills.map((till) => till.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin })),
      ]);
      expect(done?.status).toBe(200);
      expect(pins.filter(({ status }) => status >= 500)).toEqual([]);
      for (const till of tills) expect((await till.get('/v1/staff')).status).toBe(401);
    }
  });

  it('อนุมัติสองคำขอพร้อมกันได้คำขอเดียว', async () => {
    const shop = await openShopWithDevice();
    const { body } = await shop.owner.post('/v1/registers', { name: 'จุดสอง' });
    const { device: second } = await enroll(shop.owner, body.id);
    const requests = [await openOk(shop.device), await openOk(second)];
    for (const { id, code } of requests) await check(id, code);
    const codes = [await approval(), await approval()];
    const replies = await Promise.all(
      requests.map(({ id }, index) => operate(id, 'approve', codes[index] ?? {})),
    );
    expect(replies.filter(({ status }) => status === 200).length).toBeLessThanOrEqual(1);
    const rows = await admin(
      `SELECT 1 FROM auth.owner_recoveries WHERE shop_id = $1 AND approved_at IS NOT NULL`,
      [shop.shopId],
    );
    expect(rows.length).toBeLessThanOrEqual(1);
  });

  it('SMS แจ้งส่งไม่สำเร็จไม่ทำให้ขั้นตอนหยุด และ log ไม่มีเบอร์', async () => {
    const sent: string[] = [];
    const failing = startApp({
      sendSms: async (phone, text) => {
        if (text.includes('มีคนขอย้ายร้าน')) throw new Error(phone);
        sent.push(text);
      },
    });
    try {
      const { device, phone } = await openShopWithDevice();
      const client = new Client(failing.app);
      for (const [name, value] of device.cookies) client.cookies.set(name, value);
      const { body } = await client.post('/v1/recoveries/code', { phone: newPhone() });
      const code = /\d{6}/.exec(sent.at(-1) ?? '')?.[0];
      const reply = await client.post('/v1/recoveries', { challengeId: body.challengeId, code });
      expect(reply.status).toBe(201);
      expect(failing.log.join('')).toContain('recovery notice failed');
      expect(failing.log.join('')).not.toContain(phone.slice(1));
    } finally {
      await failing.close();
    }
  });

  it('ลบเบอร์ใหม่ของคำขอที่ไม่สำเร็จหลัง 90 วัน แต่เก็บของคำขอที่สำเร็จ', async () => {
    const failed = await openOk((await openShopWithDevice()).device);
    const done = await openOk((await openShopWithDevice()).device);
    await approveOk(done);
    await endWait(done.id);
    expect((await complete(await signInAs(done.phone))).status).toBe(200);
    await admin(
      `UPDATE auth.owner_recoveries SET opened_at = now() - interval '91 days'
       WHERE id = ANY($1::uuid[])`,
      [[failed.id, done.id]],
    );
    await signInAs(newPhone());
    const rows = await admin(
      `SELECT id, new_phone_e164 AS phone FROM auth.owner_recoveries
       WHERE id = ANY($1::uuid[]) ORDER BY id`,
      [[failed.id, done.id]],
    );
    expect(rows).toEqual([
      { id: failed.id, phone: null },
      { id: done.id, phone: e164(done.phone) },
    ]);
  });

  it('log และฐานข้อมูลไม่เก็บชื่อที่ทีมงานพิมพ์', async () => {
    const { device } = await openShopWithDevice();
    const { id, code } = await openOk(device);
    const typed = 'พิมพ์ผิด เฉพาะข้อนี้';
    await check(id, code, { name: typed });
    const rows = await admin('SELECT * FROM auth.owner_recoveries WHERE id = $1', [id]);
    expect(JSON.stringify(rows)).not.toContain(typed);
    expect(log.join('')).not.toContain(typed);
  });
});
