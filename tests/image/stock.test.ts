import { randomInt, randomUUID } from 'node:crypto';
import type { PushedOperation, PushResponse, StockHistory, StockMove, StockPull } from '@pos/core';
import { afterAll, describe, expect, it } from 'vitest';
import { createHelpers, ownerPin, startApp } from './account-client.ts';
import { queryAs } from './database.ts';

const running = startApp();
const { openShop, enroll } = createHelpers(running);
afterAll(running.close);

const admin = <Row extends object>(sql: string, values: unknown[] = []) =>
  queryAs<Row & Record<string, unknown>>('pos', 'pos', sql, values);
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** ร้านที่มีสองเครื่อง คนขายหนึ่งคน และสินค้าที่ตัดสต๊อกหนึ่งตัว */
async function openStockShop() {
  const shop = await openShop();
  const { owner } = shop;
  const { body: cashier } = await owner.post('/v1/staff', { name: 'คนขายสมมติ', pin: '4829' });
  const { body: second } = await owner.post('/v1/registers', { name: 'จุดคิดเงิน 2' });
  const productId = randomUUID();
  const product = { id: productId, name: 'นมสด', priceSatang: 4500, costSatang: 3210 };
  await owner.post('/v1/products', { ...product, unitName: 'ขวด', trackStock: true });
  const till = async (registerId: string) => {
    const { device: client, deviceId } = await enroll(owner, registerId);
    let seq = 0;
    return { client, deviceId, nextSeq: () => ++seq };
  };
  return {
    ...shop,
    cashierId: cashier.id as string,
    productId,
    first: await till(shop.registerId),
    second: await till(second.id),
  };
}
type StockShop = Awaited<ReturnType<typeof openStockShop>>;
type Till = StockShop['first'];

const move = (
  shop: StockShop,
  till: Till,
  values: Partial<StockMove>,
  occurredAt = new Date().toISOString(),
): PushedOperation => {
  const { productId, ownerId } = shop;
  const defaults: StockMove = {
    kind: 'receive',
    productId,
    qtyMilli: 1000,
    staffId: ownerId,
    approvedBy: null,
  };
  return {
    opId: randomUUID(),
    seq: till.nextSeq(),
    type: 'stock.move',
    entityId: randomUUID(),
    occurredAt,
    payload: { ...defaults, ...values },
  } as PushedOperation;
};
async function send({ client, deviceId }: Till, ...operations: PushedOperation[]) {
  const { status, body } = await client.post('/v1/sync/push', {
    deviceId,
    pendingCount: operations.length,
    operations,
  });
  expect(status, JSON.stringify(body)).toBe(200);
  return (body as PushResponse).results.map((result) => result.errorCode ?? result.status);
}

/** ยอดที่เก็บไว้ต้องเท่ากับจำนวนที่นับครั้งล่าสุดบวกรายการหลังจากนั้นเสมอ */
async function onHand(productId: string): Promise<number> {
  const rows = await admin<{ balance: number; total: number }>(
    `WITH moves AS (
       SELECT delta_milli, counted_milli, least(occurred_at, received_at) AS at
       FROM pos.stock_movements WHERE product_id = $1),
     counts AS (
       SELECT counted_milli, at FROM moves
       WHERE counted_milli IS NOT NULL AND at = (SELECT max(at) FROM moves WHERE counted_milli IS NOT NULL)
       UNION ALL
       SELECT 0, '-infinity' WHERE NOT EXISTS (SELECT 1 FROM moves WHERE counted_milli IS NOT NULL))
     SELECT coalesce((SELECT on_hand_milli FROM pos.stock_balances WHERE product_id = $1), 0)::float8 AS balance,
            (counted_milli + coalesce((SELECT sum(delta_milli) FROM moves
                                       WHERE moves.counted_milli IS NULL AND moves.at > counts.at), 0))::float8 AS total
     FROM counts`,
    [productId],
  );
  // นับพร้อมกันในมิลลิวินาทีเดียวกัน ใช้ครั้งไหนก็ถูก
  expect(rows.map(({ total }) => total)).toContain(rows[0]?.balance);
  return rows[0]?.balance ?? Number.NaN;
}
const movements = (productId: string) =>
  admin<{ reason: string; delta: number; cost: number | null }>(
    `SELECT reason, delta_milli::float8 AS delta, unit_cost_satang::float8 AS cost
     FROM pos.stock_movements WHERE product_id = $1 ORDER BY occurred_at, id`,
    [productId],
  );
const history = (shopId: string) =>
  admin<{
    action: string;
    actor_staff_id: string;
    approved_by: string | null;
    after: Record<string, unknown>;
  }>(
    `SELECT action, actor_staff_id, approved_by, after FROM pos.audit_logs
     WHERE shop_id = $1 AND action LIKE 'stock.%' ORDER BY occurred_at, id`,
    [shopId],
  );
/** เหมือนที่การรับบิลเขียน */
const sell = (shop: StockShop, qtyMilli: number, occurredAt: string) =>
  admin(
    `INSERT INTO pos.stock_movements
       (shop_id, id, branch_id, product_id, delta_milli, reason, source_id, occurred_at)
     SELECT shop_id, $2, id, $3, $4, 'sale', $2, $5 FROM pos.branches WHERE shop_id = $1`,
    [shop.shopId, randomUUID(), shop.productId, -qtyMilli, occurredAt],
  );

describe('ปรับสต๊อกจากเครื่อง', () => {
  it('รับเข้า ของเสีย และใช้เอง ใส่เครื่องหมาย ต้นทุน และประวัติให้เอง', async () => {
    const shop = await openStockShop();
    const { first, productId, cashierId, shopId } = shop;
    const [t1, t2, t3] = [minutesAgo(3), minutesAgo(2), minutesAgo(1)];
    expect(
      await send(
        first,
        move(shop, first, { qtyMilli: 12_000, staffId: cashierId }, t1),
        move(shop, first, { kind: 'waste', qtyMilli: 2000, staffId: cashierId }, t2),
        move(shop, first, { kind: 'own_use', qtyMilli: 500 }, t3),
      ),
    ).toEqual(['applied', 'applied', 'applied']);
    expect(await onHand(productId)).toBe(9500);
    expect((await movements(productId)).map(({ reason, delta }) => [reason, delta])).toEqual([
      ['receive', 12_000],
      ['waste', -2000],
      ['own_use', -500],
    ]);
    const entries = await history(shopId);
    expect(entries.map(({ action }) => action)).toEqual([
      'stock.receive',
      'stock.waste',
      'stock.own_use',
    ]);
    expect(entries[1]).toMatchObject({
      actor_staff_id: cashierId,
      approved_by: null,
      after: {
        name: 'นมสด',
        unit_name: 'ขวด',
        qty_milli: 2000,
        delta_milli: -2000,
        needs_approval: false,
      },
    });
  });

  it('ใช้ต้นทุน ณ เวลาที่ปรับ', async () => {
    const shop = await openStockShop();
    await send(shop.first, move(shop, shop.first, {}));
    expect(await movements(shop.productId)).toEqual([
      { reason: 'receive', delta: 1000, cost: 3210 },
    ]);
  });

  it('ส่งซ้ำเรียงกันและพร้อมกันอย่างละ 10 ครั้งนับครั้งเดียว', async () => {
    const shop = await openStockShop();
    const { first, productId, shopId } = shop;
    const receive = move(shop, first, { qtyMilli: 5000 });
    const count = move(shop, first, { kind: 'count', qtyMilli: 7000 });
    for (let i = 0; i < 10; i++) await send(first, receive);
    await Promise.all(Array.from({ length: 10 }, () => send(first, count)));
    expect(await onHand(productId)).toBe(7000);
    expect(await movements(productId)).toHaveLength(2);
    expect(await history(shopId)).toHaveLength(2);
  });

  it('สองเครื่องรับเข้า ตัด และนับพร้อมกัน ยอดเท่ากับจำนวนที่นับบวกรายการหลังนับเสมอ', async () => {
    const shop = await openStockShop();
    const { first, second, productId } = shop;
    const work = Array.from({ length: 24 }, (_, index) => {
      const till = index % 2 ? first : second;
      const kind = (['receive', 'waste', 'own_use', 'count'] as const)[index % 4] ?? 'receive';
      return send(till, move(shop, till, { kind, qtyMilli: 1000 * (index + 1) }));
    });
    expect((await Promise.all(work)).flat()).toEqual(Array(24).fill('applied'));
    await onHand(productId);
    await send(first, move(shop, first, { kind: 'count', qtyMilli: 3000 }));
    expect(await onHand(productId)).toBe(3000);
  });
});

describe('นับใหม่', () => {
  const approved = ({ cashierId, ownerId }: StockShop) => ({
    kind: 'count' as const,
    staffId: cashierId,
    approvedBy: ownerId,
  });

  it('ถึงเซิร์ฟเวอร์ช้า ได้เท่าที่นับลบของที่ขายหลังเวลานับ', async () => {
    const shop = await openStockShop();
    const { first, second, productId } = shop;
    await send(first, move(shop, first, { qtyMilli: 20_000 }, minutesAgo(60)));
    const count = move(shop, second, { ...approved(shop), qtyMilli: 15_000 }, minutesAgo(30));
    await sell(shop, 3000, minutesAgo(40));
    await sell(shop, 2000, minutesAgo(10));
    await send(second, count);
    expect(await onHand(productId)).toBe(13_000);
  });

  it('นับได้เท่าเดิมยังเก็บเป็นรายการ มีประวัติ และส่งซ้ำได้รายการเดียว', async () => {
    const shop = await openStockShop();
    const { first, productId, shopId, ownerId } = shop;
    await send(first, move(shop, first, { qtyMilli: 4000 }, minutesAgo(5)));
    const count = move(shop, first, { ...approved(shop), qtyMilli: 4000 });
    expect(await send(first, count)).toEqual(['applied']);
    expect(await send(first, count)).toEqual(['duplicate']);
    expect(await movements(productId)).toHaveLength(2);
    expect(await onHand(productId)).toBe(4000);
    expect(await history(shopId)).toMatchObject([
      {},
      { approved_by: ownerId, after: { delta_milli: 0, superseded: false, needs_approval: true } },
    ]);
  });

  it('รายการที่เกิดก่อนนับแต่มาถึงทีหลังไม่เปลี่ยนยอด รายการหลังนับยังเปลี่ยน', async () => {
    const shop = await openStockShop();
    const { first, second, productId } = shop;
    // นับได้เท่าที่ระบบมีพอดี ก็ต้องกันบิลที่มาช้าได้
    await send(first, move(shop, first, { qtyMilli: 10_000 }, minutesAgo(60)));
    await send(first, move(shop, first, { ...approved(shop), qtyMilli: 10_000 }, minutesAgo(30)));
    await sell(shop, 2000, minutesAgo(40));
    for (const kind of ['receive', 'waste', 'own_use'] as const) {
      await send(second, move(shop, second, { kind, qtyMilli: 3000 }, minutesAgo(35)));
    }
    expect(await onHand(productId)).toBe(10_000);
    expect(await movements(productId)).toHaveLength(6);
    await sell(shop, 1000, minutesAgo(20));
    expect(await onHand(productId)).toBe(9000);
    const { body } = await first.client.get(`/v1/products/${productId}/stock-movements`);
    expect((body as StockHistory).movements.map((row) => row.countedMilli)).toEqual([
      ...[null, 10_000, null, null, null, null, null],
    ]);
  });

  it('สามเครื่องขาย รับเข้า ตัด และนับ ส่งสลับหรือพร้อมกันแบบสุ่ม ได้ยอดตามลำดับเวลาจริง', async () => {
    for (let round = 0; round < 12; round++) {
      const shop = await openStockShop();
      const { first, second, productId } = shop;
      const queues: (() => Promise<unknown>)[][] = [[], [], []];
      let expected = 0;
      for (let minute = 60; minute > 40; minute--) {
        const at = minutesAgo(minute);
        const lane = randomInt(3);
        const till = lane === 0 ? first : second;
        const qtyMilli = randomInt(1, 20) * 1000;
        const kind = (['sale', 'sale', 'receive', 'waste', 'count'] as const)[randomInt(5)];
        if (kind === 'count') expected = qtyMilli;
        else expected += kind === 'receive' ? qtyMilli : -qtyMilli;
        // เลนที่สามคือบิลของเครื่องที่ลงฐานตรง ๆ
        if (kind === 'sale' || !kind) queues[lane]?.push(() => sell(shop, qtyMilli, at));
        else {
          const operation = move(shop, till, { kind, qtyMilli }, at);
          queues[lane]?.push(() => send(till, operation));
        }
      }
      const run = async (queue: (() => Promise<unknown>)[]) => {
        for (const step of queue) await step();
      };
      if (round % 2) await Promise.all(queues.map(run));
      else {
        while (queues.some((queue) => queue.length > 0)) await queues[randomInt(3)]?.shift()?.();
      }
      expect(await onHand(productId), `รอบ ${round}`).toBe(expected);
    }
  });

  it('สองคนนับสินค้าเดียวกันพร้อมกัน ไม่หักส่วนต่างซ้ำ', async () => {
    const shop = await openStockShop();
    const { first, second, productId } = shop;
    await send(first, move(shop, first, { qtyMilli: 10_000 }, minutesAgo(5)));
    for (const qtyMilli of [8000, 6000, 9000]) {
      const at = new Date().toISOString();
      await Promise.all(
        [first, second].map((till) =>
          send(till, move(shop, till, { ...approved(shop), qtyMilli }, at)),
        ),
      );
      expect(await onHand(productId)).toBe(qtyMilli);
    }
  });

  it('การนับที่เก่ากว่ามาถึงทีหลังไม่ทับการนับที่ใหม่กว่า', async () => {
    const shop = await openStockShop();
    const { first, second, productId, shopId } = shop;
    await send(first, move(shop, first, { qtyMilli: 10_000 }, minutesAgo(60)));
    const older = move(shop, second, { ...approved(shop), qtyMilli: 9000 }, minutesAgo(30));
    await send(first, move(shop, first, { ...approved(shop), qtyMilli: 7000 }, minutesAgo(10)));
    expect(await send(second, older)).toEqual(['applied']);
    expect(await onHand(productId)).toBe(7000);
    expect((await history(shopId)).map(({ after }) => after.superseded)).toEqual([
      undefined,
      true,
      false,
    ]);
  });

  it('นาฬิกาเดินนำไม่ทำให้การนับที่ทำทีหลังไม่มีผล ทั้งจากเครื่องอื่นและมือถือเจ้าของ', async () => {
    const shop = await openStockShop();
    const { owner, first, second, productId, cashierId } = shop;
    const ahead = { kind: 'count' as const, qtyMilli: 1000, staffId: cashierId };
    await send(first, move(shop, first, ahead, minutesAgo(-23 * 60)));
    expect(await onHand(productId)).toBe(1000);
    const count = { id: randomUUID(), kind: 'count', productId, qtyMilli: 50_000 };
    expect(await owner.post('/v1/stock-movements', count)).toMatchObject({
      status: 201,
      body: { onHandMilli: 50_000, superseded: false },
    });
    await send(first, move(shop, first, ahead, minutesAgo(-23 * 60)));
    await send(second, move(shop, second, { ...approved(shop), qtyMilli: 40_000 }));
    expect(await onHand(productId)).toBe(40_000);
  });

  it('ขายตอนนาฬิกาเดินนำ แล้วแก้นาฬิกาก่อนนับ ไม่หักบิลซ้ำ', async () => {
    const shop = await openStockShop();
    const { first, productId } = shop;
    await send(first, move(shop, first, { qtyMilli: 10_000 }));
    await sell(shop, 2000, minutesAgo(-5));
    await send(first, move(shop, first, { ...approved(shop), qtyMilli: 8000 }));
    expect(await onHand(productId)).toBe(8000);
  });

  it('คนขายนับโดยไม่มีเจ้าของอนุมัติ ยังรับแต่ประวัติบอก', async () => {
    const shop = await openStockShop();
    const { first, cashierId, productId, shopId } = shop;
    // คนขายอนุมัติให้ตัวเองไม่ได้
    const count = { ...approved(shop), qtyMilli: 3000, approvedBy: cashierId };
    expect(await send(first, move(shop, first, count))).toEqual(['applied']);
    expect(await onHand(productId)).toBe(3000);
    expect(await history(shopId)).toMatchObject([
      { approved_by: null, after: { needs_approval: true } },
    ]);
  });
});

describe('กักและแยกร้าน', () => {
  it('สินค้าหรือคนของร้านอื่น เวลาผิด และเนื้อหาผิดถูกกัก ไม่มีรายการ', async () => {
    const [shop, other] = [await openStockShop(), await openStockShop()];
    const { first } = shop;
    const results = await send(
      first,
      move(shop, first, { productId: other.productId }),
      move(shop, first, { staffId: other.ownerId }),
      move(shop, first, { kind: 'count', approvedBy: other.ownerId }),
      move(shop, first, {}, minutesAgo(-3 * 24 * 60)),
      move(shop, first, { qtyMilli: 0 }),
      move(shop, first, { qtyMilli: -1000 }),
    );
    expect(results).toEqual([
      'missing_reference',
      'missing_reference',
      'missing_reference',
      'wrong_time',
      'invalid_payload',
      'invalid_payload',
    ]);
    expect(await onHand(shop.productId)).toBe(0);
    expect(await onHand(other.productId)).toBe(0);
    expect(await history(shop.shopId)).toEqual([]);
  });

  it('สินค้าที่เลิกขายหรือเลิกตัดสต๊อกระหว่างเครื่องไม่มีเน็ตยังรับ', async () => {
    const shop = await openStockShop();
    await admin('UPDATE pos.products SET archived_at = now(), track_stock = false WHERE id = $1', [
      shop.productId,
    ]);
    expect(await send(shop.first, move(shop, shop.first, {}))).toEqual(['applied']);
  });

  it('แอปแก้หรือลบรายการสต๊อกและแก้ยอดตรง ๆ ไม่ได้', async () => {
    const [rights] = await admin(
      `SELECT has_table_privilege('pos_app', 'pos.stock_movements', 'UPDATE') AS change,
              has_table_privilege('pos_app', 'pos.stock_movements', 'DELETE') AS remove,
              has_table_privilege('pos_app', 'pos.stock_balances', 'UPDATE') AS balance`,
    );
    expect(rights).toEqual({ change: false, remove: false, balance: false });
  });
});

describe('เจ้าของกดรับงานที่ถูกกัก', () => {
  const accept = async ({ owner }: StockShop, id: string, errorCode: string) => {
    const decision = { action: 'accept', errorCode };
    const { status, body } = await owner.post(`/v1/sync/quarantine/${id}/resolve`, decision);
    expect([status, body.status]).toEqual([200, 'applied']);
  };

  it.each([
    ['ช้าไปหนึ่งปี', 365 * 24 * 60],
    ['เร็วไปหนึ่งปี', -365 * 24 * 60],
  ])('นับด้วยเครื่องที่นาฬิกา%s ได้ยอดตามเวลาที่เซิร์ฟเวอร์ได้รับ', async (_name, minutes) => {
    const shop = await openStockShop();
    const { first, second, productId, ownerId } = shop;
    await send(first, move(shop, first, { qtyMilli: 10_000 }));
    const count = move(shop, second, { kind: 'count', qtyMilli: 8000 }, minutesAgo(minutes));
    expect(await send(second, count)).toEqual(['wrong_time']);
    // ขายหลังนับแต่ก่อนเจ้าของกดรับ
    await sell(shop, 1000, new Date().toISOString());
    await accept(shop, count.opId, 'wrong_time');
    expect(await onHand(productId)).toBe(7000);
    // นับอีกครั้งหลังจากนั้นต้องมีผล
    await send(first, move(shop, first, { kind: 'count', qtyMilli: 5000, staffId: ownerId }));
    expect(await onHand(productId)).toBe(5000);
  });

  it('นับจากเครื่องที่ถูกถอดด้วยนาฬิกาเดินนำ ไม่ทับรายการหลังจากที่เซิร์ฟเวอร์ได้รับ', async () => {
    const shop = await openStockShop();
    const { owner, first, second, productId } = shop;
    await send(first, move(shop, first, { qtyMilli: 10_000 }));
    await owner.post(`/v1/devices/${second.deviceId}/revoke`);
    const count = move(shop, second, { kind: 'count', qtyMilli: 8000 }, minutesAgo(-60));
    expect(await send(second, count)).toEqual(['device_revoked']);
    await send(first, move(shop, first, { qtyMilli: 3000 }));
    await accept(shop, count.opId, 'device_revoked');
    expect(await onHand(productId)).toBe(11_000);
  });
});

describe('ยอดที่ส่งลงเครื่อง', () => {
  const pull = async ({ client }: Till, since?: string): Promise<StockPull> => {
    const query = since ? `?since=${encodeURIComponent(since)}` : '';
    const { status, body } = await client.get(`/v1/sync/stock${query}`);
    expect(status, JSON.stringify(body)).toBe(200);
    return body;
  };

  it('อีกเครื่องเห็นยอดใหม่ และได้ลำดับงานของตัวเองเท่านั้น', async () => {
    const shop = await openStockShop();
    const { first, second, productId } = shop;
    const empty = await pull(second);
    expect(empty).toMatchObject({ deviceId: second.deviceId, lastSeq: 0, balances: [] });
    await send(first, move(shop, first, { qtyMilli: 2500 }), move(shop, first, {}));
    const balances = [{ productId, onHandMilli: 3500 }];
    expect(await pull(second, empty.serverTime)).toMatchObject({ lastSeq: 0, balances });
    expect(await pull(first)).toMatchObject({ deviceId: first.deviceId, lastSeq: 2, balances });
  });

  it('งานที่ถูกกักนับเป็นลำดับที่รวมแล้ว เพื่อให้จอตรงกับเซิร์ฟเวอร์', async () => {
    const shop = await openStockShop();
    const { first } = shop;
    await send(first, move(shop, first, { productId: randomUUID() }));
    expect(await pull(first)).toMatchObject({ lastSeq: 1, balances: [] });
  });

  it('ดึงตั้งแต่ `since` ได้เฉพาะที่เปลี่ยน และไม่ส่งสินค้าที่เลิกขาย', async () => {
    const shop = await openStockShop();
    const { first, productId } = shop;
    await send(first, move(shop, first, {}));
    const inOneHour = new Date(Date.now() + 3_600_000).toISOString();
    expect((await pull(first, inOneHour)).balances).toEqual([]);
    expect((await first.client.get('/v1/sync/stock?since=x')).status).toBe(400);
    await admin('UPDATE pos.products SET archived_at = now() WHERE id = $1', [productId]);
    expect((await pull(first)).balances).toEqual([]);
  });
});

describe('รายการล่าสุดและปรับจากมือถือเจ้าของ', () => {
  it('คนขายเห็นรายการและชื่อคนทำ ไม่เห็นต้นทุน ได้ไม่เกิน 20 รายการ', async () => {
    const shop = await openStockShop();
    const { first, productId, cashierId } = shop;
    const operations = Array.from({ length: 22 }, (_, index) =>
      move(shop, first, { staffId: cashierId }, minutesAgo(30 - index)),
    );
    await send(first, ...operations);
    const { status, body } = await first.client.get(`/v1/products/${productId}/stock-movements`);
    expect(status).toBe(200);
    const { onHandMilli, movements: rows } = body as StockHistory;
    expect(onHandMilli).toBe(22_000);
    expect(rows).toHaveLength(20);
    expect(rows[0]).toEqual({
      id: operations.at(-1)?.entityId,
      reason: 'receive',
      deltaMilli: 1000,
      countedMilli: null,
      staffName: 'คนขายสมมติ',
      occurredAt: operations.at(-1)?.occurredAt,
    });
    // เลขสุ่มใน uuid และเวลาอาจบังเอิญตรงกับต้นทุน
    const movements = rows.map(({ id: _id, occurredAt: _at, ...row }) => row);
    expect(JSON.stringify({ ...body, movements })).not.toMatch(/cost|3210/);
  });

  it('เจ้าของปรับจากมือถือ ส่งซ้ำพร้อมกันได้รายการเดียว และเห็นยอดในรายการสินค้า', async () => {
    const shop = await openStockShop();
    const { owner, first, productId, shopId, ownerId } = shop;
    const receive = { id: randomUUID(), kind: 'receive', productId, qtyMilli: 6000 };
    const replies = await Promise.all(
      Array.from({ length: 10 }, () => owner.copy().post('/v1/stock-movements', receive)),
    );
    expect(replies.map(({ status, body }) => [status, body])).toEqual(
      Array(10).fill([201, { onHandMilli: 6000, superseded: false }]),
    );
    const count = { id: randomUUID(), kind: 'count', productId, qtyMilli: 6000 };
    for (let i = 0; i < 2; i++) await owner.post('/v1/stock-movements', count);
    expect(await onHand(productId)).toBe(6000);
    expect(await history(shopId)).toMatchObject([
      { action: 'stock.receive', actor_staff_id: ownerId },
      { action: 'stock.count', after: { delta_milli: 0, needs_approval: false } },
    ]);
    const { body } = await owner.get('/v1/catalog');
    expect(body.products).toMatchObject([{ id: productId, onHandMilli: 6000 }]);

    // คนขายที่ใช้เครื่องอยู่เรียกเส้นทางของเจ้าของไม่ได้
    expect((await first.client.post('/v1/stock-movements', receive)).status).toBe(401);
    const pin = first.client.copy();
    await pin.post('/v1/auth/pin', { staffId: ownerId, pin: ownerPin });
    const waste = { id: randomUUID(), kind: 'waste', productId, qtyMilli: 1000 };
    expect((await pin.post('/v1/stock-movements', waste)).body).toMatchObject({
      onHandMilli: 5000,
    });
  });

  it('ส่งรหัสเดิมหลังผ่านไปหลายวันได้ผลเดิม แต่เนื้อหาใหม่หรือเศษของชิ้นไม่รับ', async () => {
    const { owner, productId, shopId } = await openStockShop();
    const receive = { id: randomUUID(), kind: 'receive', productId, qtyMilli: 6000 };
    const count = { id: randomUUID(), kind: 'count', productId, qtyMilli: 6000 };
    for (const movement of [receive, count]) await owner.post('/v1/stock-movements', movement);
    await admin(
      `UPDATE pos.audit_logs SET occurred_at = occurred_at - interval '9 days' WHERE shop_id = $1`,
      [shopId],
    );
    for (const movement of [receive, count]) {
      expect(await owner.post('/v1/stock-movements', movement)).toMatchObject({
        status: 201,
        body: { onHandMilli: 6000, superseded: false },
      });
    }
    expect(await owner.post('/v1/stock-movements', { ...receive, qtyMilli: 7000 })).toMatchObject({
      status: 409,
      body: { code: 'stock_movement_conflict' },
    });
    const half = { ...receive, id: randomUUID(), qtyMilli: 1500 };
    expect((await owner.post('/v1/stock-movements', half)).status).toBe(400);
    expect(await onHand(productId)).toBe(6000);
    expect(await history(shopId)).toHaveLength(2);
  });

  it('ใช้สินค้าของร้านอื่นไม่ได้', async () => {
    const [shop, other] = [await openStockShop(), await openStockShop()];
    const target = { productId: other.productId, qtyMilli: 1000 };
    expect(
      await shop.owner.post('/v1/stock-movements', { id: randomUUID(), kind: 'count', ...target }),
    ).toMatchObject({ status: 404, body: { code: 'product_not_found' } });
    for (const client of [shop.owner, shop.first.client]) {
      const { status } = await client.get(`/v1/products/${other.productId}/stock-movements`);
      expect(status).toBe(404);
    }
    expect(await onHand(other.productId)).toBe(0);
  });

  it('ตั้งจำนวนที่เตือนใกล้หมด และแก้แล้วมีประวัติ', async () => {
    const { owner, productId, shopId } = await openStockShop();
    const { body: before } = await owner.get(`/v1/products/${productId}`);
    expect(before).toMatchObject({ lowStockMilli: null, onHandMilli: 0 });
    const change = { rev: before.rev, lowStockMilli: 5000 };
    expect((await owner.patch(`/v1/products/${productId}`, change)).body).toMatchObject({
      lowStockMilli: 5000,
    });
    const [entry] = await admin<{ after: unknown }>(
      `SELECT after FROM pos.audit_logs WHERE shop_id = $1 AND action = 'product.update'`,
      [shopId],
    );
    expect(entry?.after).toMatchObject({ low_stock_milli: 5000 });
  });
});
