import { afterAll, describe, expect, it } from 'vitest';
import type { ShopTransaction } from '../../apps/api/src/platform/index.ts';
import { createHelpers, startApp } from './account-client.ts';
import { connect } from './database.ts';
import { count, createTills, sale, saleCounts, send, sendOne, type Till } from './till.ts';

const running = startApp();
const { database } = running;
const { openShop, enroll } = createHelpers(running);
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
    const holder = await connect('pos');
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM pos.stock_balances WHERE product_id = $1 FOR UPDATE', [
      till.productId,
    ]);
    const bills = [sale(till), sale(till)];
    const { deviceId } = till;
    const body = { deviceId, pendingCount: 2, operations: bills };
    const pushed = till.client.post('/v1/sync/push', body);
    // บิลแรกรอสต๊อกอยู่และถือหนึ่งส่วน งานค้างอีก 4 จึงได้ 3 และได้ส่วนของบิลแรกก่อนบิลที่สอง
    await expect
      .poll(async () => {
        const { rows } = await holder.query(
          `SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`,
        );
        return rows.length;
      })
      .toBe(1);
    const held = hold(till.shopId, 4, { running: 4 });
    await expect.poll(held.startedCount).toBe(3);
    await holder.end();
    await held.ready;
    expect(await pushed).toMatchObject(BUSY);
    await held.release();
    expect(await count('orders', till.shopId)).toBe(2);
    const { results } = await send(till, bills);
    expect(results.map(({ status }) => status)).toEqual(['duplicate', 'applied']);
    expect(await count('orders', till.shopId)).toBe(3);
    expect(await count('sync_quarantine', till.shopId)).toBe(0);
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
