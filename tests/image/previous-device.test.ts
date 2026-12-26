import { randomUUID } from 'node:crypto';
import type { Register } from '@pos/core';
import { afterAll, describe, expect, it } from 'vitest';
import { type Client, createHelpers, startApp } from './account-client.ts';
import {
  addProduct,
  admin,
  count,
  createTills,
  type Send,
  sale,
  send,
  sendOne,
  seriesOf,
  shiftOpen,
  type Till,
} from './till.ts';

const running = startApp();
const { openShop, newCode, enroll } = createHelpers(running);
const { openTill, prepareTill } = createTills({ openShop, enroll });
afterAll(running.close);

/** จับคู่เบราว์เซอร์เดิมใหม่ โดยคุกกี้ของเครื่องเดิมยังติดไปกับคำขอ */
async function pairAgain(client: Client, shop: Pick<Till, 'owner' | 'registerId'>) {
  const code = await newCode(shop.owner, shop.registerId);
  const { status, body } = await client.post('/v1/devices/enroll', { code, label: 'เครื่องใหม่' });
  expect(status, JSON.stringify(body)).toBe(201);
  return body.deviceId as string;
}
const revoke = async (till: Till, deviceId = till.deviceId) =>
  expect((await till.owner.post(`/v1/devices/${deviceId}/revoke`)).status).toBeLessThan(300);

const pushFor = (client: Client, deviceId: string, operations: Send[], pendingCount?: number) =>
  client.post('/v1/sync/push', {
    deviceId,
    pendingCount: pendingCount ?? operations.length,
    operations,
  });

async function previousDevices({ owner }: Pick<Till, 'owner'>) {
  const { status, body } = await owner.get('/v1/registers');
  expect(status).toBe(200);
  return (body.registers as Register[]).flatMap((register) => register.previousDevices);
}

const quarantined = (shopId: string) =>
  admin(
    `SELECT o.device_id, o.device_seq::int AS seq, q.error_code
     FROM pos.sync_quarantine q JOIN pos.sync_ops o ON o.shop_id = q.shop_id AND o.op_id = q.op_id
     WHERE q.shop_id = $1 ORDER BY o.device_id, o.device_seq`,
    [shopId],
  );

describe('เปลี่ยนเครื่อง', () => {
  it('เครื่องใหม่ที่จุดเดิมเปิดกะและขายต่อได้ บิลของสองเครื่องอยู่ครบและเลขไม่ซ้ำ', async () => {
    const till = await openTill();
    expect(await sendOne(till, sale(till))).toMatchObject({ status: 'applied' });
    const { device: client, deviceId } = await enroll(till.owner, till.registerId);
    let seq = 0;
    const next: Till = {
      ...till,
      client,
      deviceId,
      shiftId: randomUUID(),
      seriesId: await seriesOf(deviceId, 'receipt'),
      nextSeq: () => ++seq,
    };
    const { results } = await send(next, [shiftOpen(next), sale(next)]);
    expect(results).toMatchObject([{ status: 'applied' }, { status: 'applied' }]);

    const numbers = await admin(
      `SELECT DISTINCT s.prefix, d.doc_no FROM pos.documents d
       JOIN pos.doc_series s ON s.shop_id = d.shop_id AND s.id = d.series_id WHERE d.shop_id = $1`,
      [till.shopId],
    );
    expect(numbers).toHaveLength(2);
    expect(new Set(numbers.map(({ prefix }) => prefix)).size).toBe(2);
  });

  it('เบราว์เซอร์ที่จับคู่ใหม่ส่งบิลค้างเข้าที่กักในชื่อเครื่องเดิมด้วยลำดับเดิม', async () => {
    const till = await openTill();
    const held = [sale(till), sale(till)];
    await revoke(till);
    const deviceId = await pairAgain(till.client, till);

    const { status, body } = await pushFor(till.client, till.deviceId, held);
    expect(status).toBe(200);
    expect(body.results).toMatchObject(
      held.map(({ opId }) => ({ opId, status: 'quarantined', errorCode: 'device_revoked' })),
    );
    expect(await quarantined(till.shopId)).toEqual(
      held.map(({ seq }) => ({ device_id: till.deviceId, seq, error_code: 'device_revoked' })),
    );
    // เครื่องปัจจุบันยังส่งงานของตัวเองได้ตามปกติ
    expect((await pushFor(till.client, deviceId, [])).status).toBe(200);
  });

  it('จับคู่ใหม่สองครั้ง บิลที่ค้างของทุกครั้งส่งได้ แม้ย้ายจุดคิดเงิน', async () => {
    const till = await openTill();
    const first = sale(till);
    await revoke(till);
    const { body: register } = await till.owner.post('/v1/registers', { name: 'จุดที่สอง' });
    const secondId = await pairAgain(till.client, { ...till, registerId: register.id });
    const second = { ...sale(till), seq: 1 };
    await revoke(till, secondId);
    await pairAgain(till.client, till);

    expect((await pushFor(till.client, till.deviceId, [first])).status).toBe(200);
    expect((await pushFor(till.client, secondId, [second])).status).toBe(200);
    const held = await quarantined(till.shopId);
    expect(held.map(({ device_id }) => device_id).sort()).toEqual([till.deviceId, secondId].sort());
  });

  it('ส่งซ้ำและส่งพร้อมกันหลายครั้งไม่เกิดบิลซ้ำ', async () => {
    const till = await openTill();
    const applied = sale(till);
    await sendOne(till, applied);
    const held = sale(till);
    await revoke(till);
    await pairAgain(till.client, till);

    const replies = await Promise.all(
      Array.from({ length: 10 }, () => pushFor(till.client, till.deviceId, [applied, held])),
    );
    for (const { status, body } of replies) {
      expect(status).toBe(200);
      expect(body.results[0]).toMatchObject({ status: 'duplicate' });
    }
    expect(await count('orders', till.shopId)).toBe(1);
    expect(await count('sync_quarantine', till.shopId)).toBe(1);
  });

  it('เจ้าของรับบิลที่ส่งแทนแล้วนับยอด', async () => {
    const till = await openTill();
    const held = sale(till);
    await revoke(till);
    await pairAgain(till.client, till);
    await pushFor(till.client, till.deviceId, [held]);

    const { body: page } = await till.owner.get('/v1/sync/quarantine');
    expect(page.revokedDevices).toMatchObject([{ billCount: 1 }]);
    const { status } = await till.owner.post(`/v1/sync/quarantine/${held.opId}/resolve`, {
      action: 'accept',
      errorCode: 'device_revoked',
    });
    expect(status).toBe(200);
    const orders = await admin('SELECT id, device_id FROM pos.orders WHERE shop_id = $1', [
      till.shopId,
    ]);
    expect(orders).toEqual([{ id: held.entityId, device_id: till.deviceId }]);
  });
});

describe('สิทธิ์ส่งแทน', () => {
  const refused = async (client: Client, target: Till) => {
    const { status, body } = await pushFor(client, target.deviceId, [sale(target)]);
    expect([status, body.code]).toEqual([409, 'wrong_device']);
    expect(await count('sync_quarantine', target.shopId)).toBe(0);
    expect(await count('orders', target.shopId)).toBe(0);
  };

  it('ส่งแทนเครื่องอื่นของร้านไม่ได้ แม้มาแทนที่จุดเดียวกัน', async () => {
    const till = await openTill();
    const { device } = await enroll(till.owner, till.registerId);
    await refused(device, till);
  });

  it('เครื่องเดิมส่งแทนเครื่องใหม่ไม่ได้', async () => {
    const till = await openTill();
    const old = till.client.copy();
    await revoke(till);
    const deviceId = await pairAgain(till.client, till);
    await refused(old, { ...till, deviceId });
  });

  it('ส่งแทนเครื่องของร้านอื่นไม่ได้ แม้เบราว์เซอร์นี้เคยเป็นเครื่องนั้น', async () => {
    const till = await openTill();
    const other = await openShop();
    await revoke(till);
    const deviceId = await pairAgain(till.client, other);
    await refused(till.client, till);
    expect(
      await admin('SELECT previous_device_id FROM pos.devices WHERE id = $1', [deviceId]),
    ).toEqual([{ previous_device_id: null }]);
  });

  it('หมดสิทธิ์เมื่อเครื่องเดิมถูกถอดเกิน 30 วัน', async () => {
    const till = await openTill();
    await revoke(till);
    await pairAgain(till.client, till);
    const revokedFor = (days: number, minutes: number) =>
      admin(
        `UPDATE pos.devices SET revoked_at = now() - make_interval(days => $2, mins => $3)
         WHERE id = $1`,
        [till.deviceId, days, minutes],
      );
    await revokedFor(30, 1);
    const { status, body } = await pushFor(till.client, till.deviceId, [sale(till)]);
    expect([status, body.code]).toEqual([401, 'device_revoked']);
    expect(await count('sync_quarantine', till.shopId)).toBe(0);
    // คำตอบนี้พูดถึงเครื่องเดิม เครื่องปัจจุบันยังใช้ได้
    expect((await till.client.get('/v1/device')).status).toBe(200);

    await revokedFor(29, 1439);
    expect((await pushFor(till.client, till.deviceId, [sale(till)])).status).toBe(200);
  });

  it('ส่งแทนได้ไม่เกิน 10,000 งาน', async () => {
    const till = await openTill();
    await revoke(till);
    await pairAgain(till.client, till);
    await admin(
      `INSERT INTO pos.sync_ops (shop_id, op_id, device_id, device_seq, op_type, payload_hash, status)
       SELECT $1, uuidv7(), $2, 100 + n, 'fixture', 'fixture', 'quarantined'
       FROM generate_series(1, 10000) n`,
      [till.shopId, till.deviceId],
    );
    const { status } = await pushFor(till.client, till.deviceId, [sale(till)]);
    expect(status).toBe(401);
  });
});

describe('เครื่องเดิมในหน้าเครื่องขาย', () => {
  it('อยู่ในรายการจนกว่าจะแจ้งหลังถูกถอดว่าไม่มีงานเหลือ', async () => {
    const till = await openTill();
    expect(await previousDevices(till)).toEqual([]);
    // แจ้งว่าส่งครบก่อนถูกถอดไม่นับ เพราะหลังจากนั้นอาจขายตอนไม่มีเน็ต
    await pushFor(till.client, till.deviceId, [], 0);
    await revoke(till);
    await pairAgain(till.client, till);
    const [waiting] = await previousDevices(till);
    expect(waiting).toMatchObject({ id: till.deviceId, label: 'แท็บเล็ตสมมติ', pendingOps: 0 });
    const daysLeft = (Date.parse(waiting?.acceptedUntil ?? '') - Date.now()) / 86_400_000;
    expect(daysLeft).toBeGreaterThan(29.9);
    expect(daysLeft).toBeLessThanOrEqual(30);

    await pushFor(till.client, till.deviceId, [sale(till)], 3);
    expect(await previousDevices(till)).toMatchObject([{ id: till.deviceId, pendingOps: 2 }]);
    await pushFor(till.client, till.deviceId, [], 0);
    expect(await previousDevices(till)).toEqual([]);
  });

  it('หายไปหลัง 30 วัน และเห็นเฉพาะร้านตัวเอง', async () => {
    const till = await openTill();
    const other = await openShop();
    const neighbour = await prepareTill(other, await addProduct(other.shopId));
    await revoke(till);
    expect(await previousDevices(till)).toHaveLength(1);
    expect(await previousDevices(neighbour)).toEqual([]);
    await admin(`UPDATE pos.devices SET revoked_at = now() - interval '31 days' WHERE id = $1`, [
      till.deviceId,
    ]);
    expect(await previousDevices(till)).toEqual([]);
  });
});
