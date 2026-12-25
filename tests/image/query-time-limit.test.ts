import { afterAll, describe, expect, it } from 'vitest';
import {
  createAuthDatabase,
  createBillingDatabase,
  createDatabase,
  type ShopTransaction,
} from '../../apps/api/src/platform/index.ts';
import { createHelpers, startApp } from './account-client.ts';
import { connect, databaseUrl } from './database.ts';
import { addProduct, admin, createTills, sale, saleCounts, send, sendOne } from './till.ts';

const running = startApp();
const { openShop, enroll } = createHelpers(running);
const { openTill } = createTills({ openShop, enroll });

// แยกจากของ `running` ไม่งั้นข้ออื่นที่รันพร้อมกันอาจหยิบการเชื่อมต่อที่กำลังตรวจไปใช้
const database = createDatabase(databaseUrl('pos_app'), () => {});
const reports = createDatabase(databaseUrl('pos_app'), () => {});
const auth = createAuthDatabase(databaseUrl('pos_auth'), () => {});
const billing = createBillingDatabase(databaseUrl('pos_billing'), () => {});
afterAll(() =>
  Promise.all([running, database, reports, auth, billing].map((item) => item.close())),
);

const CANCELED = { code: '57014' };
const backendOf = async (tx: ShopTransaction) =>
  (await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
const isBusy = async (pid: number | undefined) => {
  const [backend] = await admin<{ busy: boolean }>(
    `SELECT state <> 'idle' AS busy FROM pg_stat_activity WHERE pid = $1`,
    [pid],
  );
  return backend?.busy;
};

/** สินค้าที่ขายแล้วหนึ่งครั้ง และการเชื่อมต่อที่ล็อกยอดคงเหลือไว้ บิลถัดไปของสินค้านี้จึงต้องรอ */
async function lockStock(till: Awaited<ReturnType<typeof openTill>>) {
  const busy = { ...till, productId: await addProduct(till.shopId) };
  expect(await sendOne(busy, sale(busy))).toMatchObject({ status: 'applied' });
  const holder = await connect('pos');
  await holder.query('BEGIN');
  const { rowCount } = await holder.query(
    'SELECT 1 FROM pos.stock_balances WHERE product_id = $1 FOR UPDATE',
    [busy.productId],
  );
  expect(rowCount).toBe(1);
  return { busy, release: () => holder.end() };
}

// แต่ละข้อต้องรอเกินเพดานจริง จึงรันพร้อมกัน
describe.concurrent('คำสั่งที่นานเกิน 10 วินาที', () => {
  it.each([
    ['pos_auth', auth.withAuth],
    ['pos_billing', billing.withBilling],
  ])('ของ %s ถูกฐานข้อมูลยกเลิก และการเชื่อมต่อใช้ต่อได้', async (_role, run) => {
    let pid: number | undefined;
    const slow = run(async (tx) => {
      pid = await backendOf(tx);
      await tx.query('SELECT pg_sleep(20)');
    });
    await expect(slow).rejects.toMatchObject(CANCELED);
    expect(await isBusy(pid)).toBe(false);
    expect(await run(backendOf)).toBe(pid);
  });

  it('ของ pos_app ถูกยกเลิก และไม่บันทึกครึ่งทาง', async () => {
    const { shopId } = await openShop();
    let pid: number | undefined;
    const slow = database.withShop(shopId, async (tx) => {
      pid = await backendOf(tx);
      await tx.query(`UPDATE pos.shops SET name = 'ครึ่งทาง' WHERE id = $1`, [shopId]);
      await tx.query('SELECT pg_sleep(20)');
    });
    await expect(slow).rejects.toMatchObject(CANCELED);
    expect(await isBusy(pid)).toBe(false);
    expect(await admin('SELECT name FROM pos.shops WHERE id = $1', [shopId])).not.toEqual([
      { name: 'ครึ่งทาง' },
    ]);
  });

  it('ของรายงานถูกยกเลิกเหมือนกัน', async () => {
    const { shopId } = await openShop();
    const slow = reports.withShopSnapshot(shopId, (tx) => tx.query('SELECT pg_sleep(20)'));
    await expect(slow).rejects.toMatchObject(CANCELED);
  });

  it('ระหว่างรับบิล ไม่กักบิล บิลก่อนหน้ายังอยู่ และส่งใหม่ได้ครบไม่ซ้ำ', async () => {
    const till = await openTill();
    const { busy, release } = await lockStock(till);
    const bills = [sale(till), sale(busy), sale(till)];
    const { results } = await send(till, bills).finally(release);
    expect(results).toMatchObject([{ opId: bills[0]?.opId, status: 'applied' }]);
    const again = await send(till, bills);
    expect(again.results.map(({ status }) => status)).toEqual(['duplicate', 'applied', 'applied']);
    // รวมบิลที่ขายก่อนล็อก
    expect(await saleCounts(till.shopId)).toEqual([4, 8, 4, 4, 8]);
  });

  it('นับทีละคำสั่ง ชุดงานที่รวมกันนานกว่านั้นจึงบันทึกครบ', async () => {
    const till = await openTill();
    const [first, second] = [await lockStock(till), await lockStock(till)];
    const startedAt = performance.now();
    setTimeout(first.release, 6000);
    setTimeout(second.release, 12_000);
    const { results } = await send(till, [sale(first.busy), sale(second.busy), sale(till)]);
    expect(results.map(({ status }) => status)).toEqual(['applied', 'applied', 'applied']);
    expect(performance.now() - startedAt).toBeGreaterThan(11_000);
  });
});
