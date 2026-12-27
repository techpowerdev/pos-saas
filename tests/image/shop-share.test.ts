import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import type { ShopTransaction } from '../../apps/api/src/platform/index.ts';
import { Client, createHelpers, startApp } from './account-client.ts';
import { connect } from './database.ts';
import {
  admin,
  count,
  createTills,
  daysFromNow,
  sale,
  saleCounts,
  send,
  sendOne,
  shiftOpen,
  type Till,
} from './till.ts';

const running = startApp();
const { database } = running;
const { openShop, newCode, enroll } = createHelpers(running);
const { openTill, prepareTill } = createTills({ openShop, enroll });
afterAll(() => running.close());

const BUSY = { status: 503, body: { code: 'shop_busy' } };
const TODAY = new Date().toISOString().slice(0, 10);
const REPORT = `/v1/reports/sales?from=${TODAY}&to=${TODAY}`;

/** งานของร้านที่ถือการเชื่อมต่อค้างไว้ `ready` สำเร็จเมื่อทำพร้อมกันครบ `running` งาน */
function hold(
  shopId: string,
  jobs: number,
  { running: expected, reports = false }: { running: number; reports?: boolean },
) {
  const gate = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  let started = 0;
  const work = async (tx: ShopTransaction) => {
    await tx.query('SELECT 1');
    started += 1;
    if (started === expected) ready.resolve();
    await gate.promise;
  };
  const run = reports ? database.withShopSnapshot : database.withShop;
  const all = Promise.allSettled(Array.from({ length: jobs }, () => run(shopId, work)));
  return {
    ready: ready.promise,
    startedCount: () => started,
    release: async () => {
      gate.resolve();
      return all;
    },
  };
}

/** ทำให้ร้านเต็มส่วนแบ่งกลางคำขอ ทันทีหลังงานที่รอแถวนี้บันทึกเสร็จ จนคำขอตอบ */
async function fillDuring<Reply>(
  shopId: string,
  [lockSql, id]: readonly [string, string],
  request: () => Promise<Reply>,
): Promise<Reply> {
  const holder = await connect('pos');
  await holder.query('BEGIN');
  expect((await holder.query(lockSql, [id])).rowCount).toBe(1);
  const reply = request();
  await expect
    .poll(async () => {
      const { rowCount } = await holder.query(
        'SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))',
      );
      return rowCount;
    })
    .toBe(1);
  // งานที่รอแถวถืออยู่หนึ่งส่วน จึงเริ่มได้ 3 และงานที่ 4 ได้ส่วนนั้นก่อนงานถัดไปของคำขอ
  const held = hold(shopId, 4, { running: 4 });
  await expect.poll(held.startedCount).toBe(3);
  await holder.end();
  await held.ready;
  return reply.finally(held.release);
}

const sellOne = async (till: Till) =>
  expect(await sendOne(till, sale(till))).toMatchObject({ status: 'applied' });

describe('ร้านที่มีงานค้างเต็มส่วนแบ่ง', () => {
  it('ร้านอื่นใช้ได้ทุกคำขอโดยไม่ต้องรอ', async () => {
    const [crowded, other] = [await openShop(), await openTill()];
    const held = hold(crowded.shopId, 30, { running: 4 });
    await held.ready;
    const startedAt = performance.now();
    await Promise.all(
      Array.from({ length: 20 }, async () => {
        expect(await other.owner.get('/v1/shop/settings')).toMatchObject({ status: 200 });
      }),
    );
    await sellOne(other);
    expect(await other.owner.get(REPORT)).toMatchObject({ status: 200 });
    expect(performance.now() - startedAt).toBeLessThan(4000);
    expect(held.startedCount()).toBe(4);
    await held.release();
  });

  it('ทำรายงานเต็มแล้วยังส่งบิลและดึงข้อมูลร้านได้ รายงานถัดไปรอแล้วได้คำตอบให้ลองใหม่', async () => {
    const till = await openTill();
    const held = hold(till.shopId, 2, { running: 2, reports: true });
    await held.ready;
    await sellOne(till);
    expect(await till.client.get('/v1/sync/pull?from=0')).toMatchObject({ status: 200 });
    const replies = await Promise.all(
      ['sales', 'shifts', 'export'].map((name) =>
        till.owner.get(REPORT.replace('/sales?', `/${name}?`)),
      ),
    );
    expect(replies).toMatchObject([BUSY, BUSY, BUSY]);
    await held.release();
    expect(await till.owner.get(REPORT)).toMatchObject({ status: 200 });
  });

  it('รายงานของหลายร้านพร้อมกันยังเหลือที่ให้ทุกร้านส่งบิล', async () => {
    const tills = await Promise.all(Array.from({ length: 5 }, openTill));
    const held = tills.map(({ shopId }, index) =>
      // 4 งานแรกเต็มเพดานรวม ร้านที่เหลือจึงรอ
      hold(shopId, 2, { running: index < 2 ? 2 : 0, reports: true }),
    );
    await Promise.all(held.slice(0, 2).map(({ ready }) => ready));
    await Promise.all(tills.map(sellOne));
    expect(held.map(({ startedCount }) => startedCount())).toEqual([2, 2, 0, 0, 0]);
    await Promise.all(held.map(({ release }) => release()));
  });
});

describe('จับคู่เครื่องตอนร้านเต็มส่วนแบ่ง', () => {
  const pair = (code: string) =>
    new Client(running.app).post('/v1/devices/enroll', { code, label: 'แท็บเล็ตสมมติ' });

  it('รหัสเดิมยังใช้ได้เมื่อลองใหม่ และใช้ได้ครั้งเดียว', async () => {
    const { owner, shopId, registerId } = await openShop();
    const code = await newCode(owner, registerId);
    const held = hold(shopId, 4, { running: 4 });
    await held.ready;
    expect(await pair(code)).toMatchObject(BUSY);
    await held.release();
    expect(await count('devices', shopId)).toBe(0);
    expect((await pair(code)).status).toBe(201);
    expect((await pair(code)).body.code).toBe('code_wrong');
    expect(await count('devices', shopId)).toBe(1);
  });

  it('เจ้าของขอรหัสใหม่ระหว่างที่รหัสเดิมรออยู่ รหัสเดิมไม่กลับมาใช้ได้', async () => {
    const { owner, shopId, registerId } = await openShop();
    const old = await newCode(owner, registerId);
    const held = hold(shopId, 4, { running: 4 });
    await held.ready;
    const waiting = pair(old);
    await expect
      .poll(() =>
        admin('SELECT 1 FROM auth.device_enrollments WHERE shop_id = $1 AND used_at IS NOT NULL', [
          shopId,
        ]),
      )
      .toHaveLength(1);
    // ร้านเต็มจนขอผ่าน API ไม่ได้ จึงใส่รหัสใหม่ที่ใช้แล้วลงฐานข้อมูลตรง ๆ
    await admin(
      `INSERT INTO auth.device_enrollments (code_hash, shop_id, register_id, expires_at, used_at)
       VALUES (decode(md5($1::text), 'hex'), $1::uuid, $2, now() + interval '11 minutes', now())`,
      [shopId, registerId],
    );
    expect(await waiting).toMatchObject(BUSY);
    await held.release();
    expect((await pair(old)).body.code).toBe('code_wrong');
  });
});

describe('ส่งบิลตอนร้านเต็มส่วนแบ่ง', () => {
  it('ตอบ shop_busy ไม่กัก และส่งใหม่แล้วบันทึกครั้งเดียว', async () => {
    const till = await openTill();
    const held = hold(till.shopId, 4, { running: 4 });
    await held.ready;
    const bill = sale(till);
    const { deviceId } = till;
    const body = { deviceId, pendingCount: 1, operations: [bill] };
    expect(await till.client.post('/v1/sync/push', body)).toMatchObject(BUSY);
    await held.release();
    expect(await count('orders', till.shopId)).toBe(0);
    expect(await sendOne(till, bill)).toMatchObject({ status: 'applied' });
    expect(await sendOne(till, bill)).toMatchObject({ status: 'duplicate' });
    expect(await count('orders', till.shopId)).toBe(1);
    expect(await count('sync_quarantine', till.shopId)).toBe(0);
  });

  it('เต็มกลางชุด บิลก่อนหน้ายังอยู่ และส่งใหม่ได้ครบไม่ซ้ำ', async () => {
    const till = await openTill();
    await sellOne(till);
    const bills = [sale(till), sale(till)];
    const body = { deviceId: till.deviceId, pendingCount: 2, operations: bills };
    const reply = await fillDuring(
      till.shopId,
      ['SELECT 1 FROM pos.stock_balances WHERE product_id = $1 FOR UPDATE', till.productId],
      () => till.client.post('/v1/sync/push', body),
    );
    expect(reply).toMatchObject(BUSY);
    expect(await count('orders', till.shopId)).toBe(2);
    const { results } = await send(till, bills);
    expect(results.map(({ status }) => status)).toEqual(['duplicate', 'applied']);
    expect(await count('orders', till.shopId)).toBe(3);
    expect(await count('sync_quarantine', till.shopId)).toBe(0);
  });
});

describe('เจ้าของจัดการบิลที่ถูกกักตอนร้านเต็มส่วนแบ่ง', () => {
  const LockItem = 'SELECT 1 FROM pos.sync_quarantine WHERE op_id = $1 FOR UPDATE';

  it('รับบิลของเครื่องที่ถูกถอด บอกจำนวนที่เหลือ และกดต่อได้ครบ', async () => {
    const till = await openTill();
    await till.owner.post(`/v1/devices/${till.deviceId}/revoke`);
    const bills = [sale(till), sale(till), sale(till)] as const;
    await send(till, [...bills]);
    const body = { deviceId: till.deviceId, lastId: bills[2].opId };
    const accept = () => till.owner.post('/v1/sync/quarantine/accept-revoked', body);

    expect(await fillDuring(till.shopId, [LockItem, bills[0].opId], accept)).toMatchObject({
      status: 200,
      body: { accepted: 1, failed: 0, remaining: 2, released: 0 },
    });
    expect(await count('orders', till.shopId)).toBe(1);
    expect(await accept()).toMatchObject({ body: { accepted: 2, failed: 0, remaining: 0 } });
    expect(await count('orders', till.shopId)).toBe(3);
  });

  it('รับกะสำเร็จแล้วตอบว่าสำเร็จ และบิลในกะที่ยังไม่ได้ตรวจกดตรวจต่อได้', async () => {
    const till = await openTill();
    const shiftId = randomUUID();
    const shift = shiftOpen({ ...till, shiftId });
    shift.payload = { ...(shift.payload as object), openedAt: daysFromNow(-3) };
    const bills = [sale(till, { shiftId }), sale(till, { shiftId })] as const;
    await send(till, [shift, ...bills]);
    const resolve = (id: string, decision: object) =>
      till.owner.post(`/v1/sync/quarantine/${id}/resolve`, decision);
    const accept = () => resolve(shift.opId, { action: 'accept', errorCode: 'wrong_time' });

    expect(await fillDuring(till.shopId, [LockItem, shift.opId], accept)).toMatchObject({
      status: 200,
      body: { status: 'applied', released: 0 },
    });
    expect(await count('orders', till.shopId)).toBe(0);
    expect(await resolve(bills[0].opId, { action: 'retry' })).toMatchObject({
      body: { status: 'applied', released: 1 },
    });
    expect(await count('orders', till.shopId)).toBe(2);
  });

  it('เต็มระหว่างตรวจบิลในกะ ตอบจำนวนที่ผ่านแล้ว', async () => {
    const till = await openTill();
    const shiftId = randomUUID();
    const shift = shiftOpen({ ...till, shiftId });
    shift.payload = { ...(shift.payload as object), openedAt: daysFromNow(-3) };
    const bills = [sale(till, { shiftId }), sale(till, { shiftId })] as const;
    await send(till, [shift, ...bills]);
    const accept = () =>
      till.owner.post(`/v1/sync/quarantine/${shift.opId}/resolve`, {
        action: 'accept',
        errorCode: 'wrong_time',
      });
    expect(await fillDuring(till.shopId, [LockItem, bills[0].opId], accept)).toMatchObject({
      status: 200,
      body: { status: 'applied', released: 1 },
    });
    expect(await count('orders', till.shopId)).toBe(1);
  });
});

it('ร้านเดียว 20 เครื่องส่งบิลค้างพร้อมกันได้ครบ', async () => {
  const first = await openTill();
  const tills = [first];
  for (let number = 2; number <= 20; number += 1) {
    const { body } = await first.owner.post('/v1/registers', { name: `เครื่อง ${number}` });
    const shop = {
      phone: '',
      owner: first.owner,
      shopId: first.shopId,
      registerId: body.id as string,
      ownerId: first.staffId,
    };
    tills.push(await prepareTill(shop, first.productId));
  }
  await Promise.all(
    tills.map(async (till) => {
      const { results } = await send(
        till,
        Array.from({ length: 10 }, () => sale(till)),
      );
      expect(results.every(({ status }) => status === 'applied')).toBe(true);
    }),
  );
  expect((await saleCounts(first.shopId))?.[0]).toBe(200);
});
