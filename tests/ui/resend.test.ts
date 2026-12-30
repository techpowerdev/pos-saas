import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncStatus } from '../../apps/web/src/sync/index.ts';
import { FakeApi, pairingCode } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';

/** เกณฑ์ของ A11 ส่วนที่ 2 ฝั่งเซิร์ฟเวอร์ตัวจริงทดสอบใน tests/image/restore.test.ts */

const DAY_MS = 86_400_000;
const RESTORE_ID = '00000000-0000-4000-8000-0000000000aa';

let web: Awaited<ReturnType<typeof startWeb>>;
let context: BrowserContext;
let page: Page;
let api: FakeApi;
const pageErrors: Error[] = [];

beforeAll(async () => {
  web = await startWeb();
});
afterAll(() => web?.close());

beforeEach(async () => {
  pageErrors.length = 0;
  api = new FakeApi();
  context = await web.browser.newContext({ viewport: { width: 1280, height: 800 } });
  context.setDefaultTimeout(10_000);
  await api.attach(context);
  page = await newPage();
  await page.goto(web.origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await useCode();
  await run('await skipOpenShift(database);');
  api.shopData = await run(`return shopData('vat', data.testId(1, 1), 0);`);
  expect(await syncNow()).toBe(true);
});
afterEach(async () => {
  await context.close();
  expect(pageErrors).toEqual([]);
});

async function newPage(): Promise<Page> {
  const opened = await context.newPage();
  opened.on('pageerror', (error) => pageErrors.push(error));
  return opened;
}
const button = (name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const isReady = () => page.getByRole('heading', { name: 'ใครกำลังขาย', exact: true }).waitFor();
async function useCode() {
  await page.getByLabel('รหัสจับคู่ 8 หลัก').fill(pairingCode);
  await button('จับคู่เครื่อง').click();
  await isReady();
}
async function reopen() {
  await page.close();
  page = await newPage();
  await page.goto(web.origin);
  await isReady();
}
/** ใช้ข้อความ เพราะ Vitest แปลงคำสั่ง import ในฟังก์ชันให้เบราว์เซอร์อ่านไม่ได้ */
function run<T>(code: string, target = page): Promise<T> {
  return target.evaluate(`(async () => {
    const { deviceStore } = await import('/src/account/device-store.ts');
    const sync = await import('/src/sync/index.ts');
    const data = await import('/src/storage-test-data.ts');
    const { shopData, skipOpenShift } = await import('/src/sale-test-data.ts');
    const database = await deviceStore.database();
    ${code}
  })()`);
}
const sell = (count: number, target = page) =>
  run<string[]>(
    `const operations = Array.from({ length: ${count} }, () => data.testSale(crypto.randomUUID()));
     await sync.recordOperations(database, operations);
     return operations.map(({ opId }) => opId);`,
    target,
  );
const syncNow = (target = page) => run<boolean>('return sync.syncNow();', target);
const status = () => run<SyncStatus>('return sync.readSyncStatus(database);');
const allSent = () =>
  vi.waitFor(
    async () => expect(await status()).toMatchObject({ pending: 0, resending: 0, stuck: 0 }),
    { timeout: 15_000, interval: 50 },
  );
/** ขายแล้วส่งถึงเซิร์ฟเวอร์ */
async function sellAndSend(count: number) {
  const sold = await sell(count);
  await allSent();
  return sold;
}
const received = () => [...api.received.keys()];
const receivedInOrder = () =>
  [...api.received.values()].sort((a, b) => a.seq - b.seq).map(({ opId }) => opId);
const pushes = () => api.pushSizes.filter((size) => size > 0);

describe('เซิร์ฟเวอร์ถูกกู้ย้อน', () => {
  it('ส่งงานที่หายซ้ำเองด้วยเนื้อหาเดิม ตามลำดับเดิม ก่อนบิลที่ขายใหม่', async () => {
    const kept = await sellAndSend(2);
    const lost = await sellAndSend(3);
    const before = structuredClone([...api.received.values()]);
    api.lose(lost);
    // ขายใหม่ก่อนเครื่องได้คุยกับเซิร์ฟเวอร์
    const fresh = await sell(2);
    await allSent();
    expect(received()).toEqual([...kept, ...lost, ...fresh]);
    expect([...api.received.values()].slice(0, 5)).toEqual(before);
  });

  it('ไม่มีอะไรหายไม่ส่งงานเก่า และหายช่วงกลางส่งเฉพาะช่วงนั้น', async () => {
    const sold = await sellAndSend(6);
    await reopen();
    await sellAndSend(1);
    expect(pushes().reduce((sum, size) => sum + size, 0)).toBe(7);

    // งานลำดับ 2 กับ 3 เพิ่งได้รับหลังสุด จึงหายไปทั้งที่งานหลังจากนั้นยังอยู่
    const late = sold.slice(1, 3);
    await run(`await database.writeState('lastSavedOpId', '${late[1]}');`);
    api.lose(late);
    api.pushSizes.length = 0;
    expect(await syncNow()).toBe(true);
    await allSent();
    expect(receivedInOrder().slice(0, 6)).toEqual(sold);
    // คำขอที่พบว่าหายไม่มีงาน แล้วส่งสองงานครั้งเดียว
    expect(api.pushSizes).toEqual([0, 2]);
  });

  it('เน็ตหลุดและปิดแอปทุกช่วงของการส่งซ้ำ แล้วส่งต่อจนครบโดยไม่ซ้ำ', async () => {
    const sold = await sellAndSend(120);
    for (const failAt of [1, 2, 3, 4]) {
      api.lose(sold.slice(10));
      let replies = 0;
      let arrived = () => {};
      const cut = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      api.beforePushReply = async () => {
        replies += 1;
        if (replies === failAt) arrived();
        return replies !== failAt;
      };
      void syncNow().catch(() => {});
      await cut;
      api.beforePushReply = async () => true;
      await reopen();
      // เปิดแอปแล้วยังไม่รู้ทันทีว่างานหาย จึงรอดูที่เซิร์ฟเวอร์
      await expect
        .poll(receivedInOrder, { message: `ตัดที่คำตอบ ${failAt}`, timeout: 15_000 })
        .toEqual(sold);
      await allSent();
      expect(await run<number>('return database.operations.count();')).toBe(120);
    }
  }, 60_000);

  it('กู้ย้อนอีกครั้งระหว่างส่งซ้ำ งานกลับมาครบ', async () => {
    const sold = await sellAndSend(120);
    api.lose(sold.slice(60));
    let hasRestoredAgain = false;
    api.beforePushReply = async () => {
      if (!hasRestoredAgain && api.received.size > 100) {
        hasRestoredAgain = true;
        api.lose(sold.slice(20));
      }
      return true;
    };
    expect(await syncNow()).toBe(true);
    await allSent();
    expect(hasRestoredAgain).toBe(true);
    expect(receivedInOrder()).toEqual(sold);
  });

  it('เปิดสองแท็บ แต่ละงานกลับไปครั้งเดียว', async () => {
    const sold = await sellAndSend(60);
    const second = await newPage();
    await second.goto(web.origin);
    await second.getByRole('heading', { name: 'ใครกำลังขาย', exact: true }).waitFor();
    api.lose(sold);
    api.pushSizes.length = 0;
    expect(await Promise.all([syncNow(), syncNow(second)])).toEqual([true, true]);
    await allSent();
    expect(receivedInOrder()).toEqual(sold);
    expect(pushes()).toEqual([50, 10]);
  });

  it('งานที่ลบจากเครื่องแล้วถูกข้าม และไม่วนถามซ้ำ', async () => {
    const sold = await sellAndSend(4);
    await run(`await database.operations.bulkDelete([1, 2]);`);
    api.lose(sold);
    api.pushSizes.length = 0;
    expect(await syncNow()).toBe(true);
    await allSent();
    expect(received()).toEqual(sold.slice(2));
    api.lose(sold);
    await run(`await database.operations.clear();`);
    expect(await syncNow()).toBe(true);
    const [fresh] = await sellAndSend(1);
    expect(received()).toEqual([fresh]);
  });

  it('งานที่ส่งไปก่อนอัปเดตแอปก็กลับมา และงานที่ส่งซ้ำไม่ถูกลบเพราะเคยส่งนานแล้ว', async () => {
    const sold = await sellAndSend(3);
    await run(`await database.state.delete('lastSavedOpId');
      await database.state.delete('shift');
      await database.operations.toCollection().modify({ sentAt: Date.now() - 29 * ${DAY_MS} });`);
    api.lose(sold.slice(1));
    expect(await syncNow()).toBe(true);
    await allSent();
    expect(receivedInOrder()).toEqual(sold);
    expect(await run<number>('return database.operations.count();')).toBe(3);
  });

  it('เซิร์ฟเวอร์รุ่นเก่าที่ไม่ตรวจงานหาย ยังส่งบิลได้เหมือนเดิม', async () => {
    const sold = await sellAndSend(2);
    api.findsLost = false;
    api.lose(sold);
    const fresh = await sellAndSend(2);
    expect(received()).toEqual(fresh);
  });

  it('พื้นที่เต็มจนย้ายงานเข้าคิวไม่ได้ งานยังอยู่ครบ และส่งเองเมื่อมีที่ว่าง', async () => {
    const sold = await sellAndSend(3);
    await page.evaluate(() => {
      const put = IDBCursor.prototype.update;
      const store = IDBObjectStore.prototype.put;
      const full = () => {
        throw new DOMException('เต็ม', 'QuotaExceededError');
      };
      IDBCursor.prototype.update = full;
      IDBObjectStore.prototype.put = full;
      Object.assign(window, {
        freeSpace: () => {
          IDBCursor.prototype.update = put;
          IDBObjectStore.prototype.put = store;
        },
      });
    });
    api.lose(sold);
    expect(await syncNow()).toBe(false);
    expect(received()).toEqual([]);
    expect(await run<number>('return database.operations.count();')).toBe(3);
    await page.evaluate('freeSpace()');
    expect(await syncNow()).toBe(true);
    await allSent();
    expect(receivedInOrder()).toEqual(sold);
  });

  it('งานที่ส่งครบแล้วจากการจับคู่ครั้งก่อน ส่งซ้ำเองในชื่อเครื่องเดิม', async () => {
    const oldId = api.me.device?.deviceId ?? '';
    const old = await sellAndSend(3);
    if (api.me.device) api.me.device.status = 'revoked';
    await page.reload();
    await button('ใส่รหัสจับคู่ใหม่').click();
    await useCode();
    expect(await run<boolean>('return sync.sendPreviousNow();')).toBe(true);
    // ฐานเดิมส่งครบและจบแล้ว จึงไม่ถูกถามอีก
    api.pushedDevices.length = 0;
    expect(await run<boolean>('return sync.sendPreviousNow();')).toBe(true);
    expect(api.pushedDevices).not.toContain(oldId);

    const fresh = await sellAndSend(1);
    api.lose([...old.slice(1), ...fresh]);
    expect(await syncNow()).toBe(true);
    await vi.waitFor(() => expect(received().sort()).toEqual([...old, ...fresh].sort()), {
      timeout: 15_000,
      interval: 50,
    });
    expect(api.pushedDevices).toContain(oldId);
  });
});

describe('ข้อมูลร้านหลังกู้ย้อน', () => {
  const names = () =>
    run<string[]>('return (await sync.readCatalog(database)).products.map(({ name }) => name);');
  const change = (rev: number, restoreId?: string | null) => {
    const { shopData } = api;
    const [product] = shopData?.products ?? [];
    if (!shopData || !product) throw new Error('ไม่มีข้อมูลร้าน');
    const added = { ...product, id: crypto.randomUUID(), rev, name: 'เพิ่มหลังสำรอง' };
    const edited = { ...product, rev, name: 'ชื่อใหม่หลังสำรอง' };
    const products = [edited, ...shopData.products.slice(1), added];
    return { ...shopData, to: rev, products, ...(restoreId !== undefined && { restoreId }) };
  };

  it('เลขในเครื่องใหม่กว่าเซิร์ฟเวอร์ ดึงใหม่ทั้งหมด และสินค้าที่หายไม่ค้าง', async () => {
    const old = api.shopData;
    const before = await names();
    api.shopData = change(5);
    expect(await syncNow()).toBe(true);
    expect(await names()).toContain('เพิ่มหลังสำรอง');
    api.shopData = old;
    expect(await syncNow()).toBe(true);
    expect((await names()).sort()).toEqual(before.sort());
  });

  it('เลขของเซิร์ฟเวอร์ตามทันแล้วก็ยังรู้จากรหัสการกู้ ดึงใหม่ครั้งเดียว', async () => {
    const old = api.shopData;
    if (!old) throw new Error('ไม่มีข้อมูลร้าน');
    const before = await names();
    api.shopData = change(5, null);
    expect(await syncNow()).toBe(true);
    api.shopData = { ...old, to: 9, restoreId: RESTORE_ID };
    expect(await syncNow()).toBe(true);
    expect((await names()).sort()).toEqual(before.sort());
    const pulls = () => api.syncCalls.filter((call) => call === 'GET /v1/sync/pull').length;
    const from = pulls();
    expect(await syncNow()).toBe(true);
    expect(pulls()).toBe(from + 1);
  });

  it('ดึงใหม่หลายหน้า ของเดิมขายต่อได้ระหว่างนั้น และลบเมื่อได้ครบเท่านั้น', async () => {
    const seen = await run<{ total: number; counts: number[]; restarted: unknown }>(`
      const { device } = await sync.readShop(database);
      const whole = { ...shopData('vat', device.deviceId, 0), shopId: device.shopId };
      const shops = whole.shops.map((shop) => ({ ...shop, id: device.shopId }));
      const empty = Object.fromEntries(Object.entries(whole)
        .map(([name, value]) => [name, Array.isArray(value) ? [] : value]));
      const [first, second] = whole.products;
      const restoreId = '${RESTORE_ID}';
      const count = async () => (await sync.readCatalog(database)).products.length;
      const total = await count();
      const { cursor } = await sync.readPullProgress(database);
      const restarted = await sync.applyPull(database,
        { ...empty, from: cursor, to: 9, hasMore: false, restoreId });
      const counts = [await count()];
      await sync.applyPull(database,
        { ...whole, shops, from: 0, to: 3, hasMore: true, products: [first], restoreId });
      counts.push(await count());
      await sync.applyPull(database, { ...empty, from: 3, to: 4, hasMore: false,
        products: [{ ...second, rev: 4 }], restoreId });
      counts.push(await count());
      return { total, counts, restarted };`);
    expect(seen.restarted).toEqual({ cursor: 0, complete: true });
    expect(seen.total).toBeGreaterThan(2);
    expect(seen.counts).toEqual([seen.total, seen.total, 2]);
  });

  it('ยอดสต๊อกที่ไม่ได้เปลี่ยนหลังกู้ก็กลับไปตรงกับเซิร์ฟเวอร์', async () => {
    api.onHand.set('01900000-0000-7000-8006-000000000001', 7000);
    const sold = await sellAndSend(1);
    expect(await syncNow()).toBe(true);
    api.onHand.clear();
    api.lose(sold);
    const queries: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/v1/sync/stock')) queries.push(new URL(request.url()).search);
    });
    expect(await syncNow()).toBe(true);
    await vi.waitFor(() => expect(queries).toContain(''), { timeout: 10_000, interval: 50 });
    await vi.waitFor(async () =>
      expect(await run(`return (await database.readState('stock')).onHand;`)).toEqual({}),
    );
  });
});

describe('ข้อความระหว่างส่งซ้ำ', () => {
  it('บอกว่าไม่ต้องขายซ้ำพร้อมจำนวนที่เหลือ โดยไม่เตือนว่าค้างนาน และหายเมื่อครบ', async () => {
    await button(/^เจ้าของสมมติ/).click();
    for (const digit of '482915') await button(digit).click();
    const sold = await sellAndSend(60);
    await run(`await database.operations.toCollection()
      .modify({ occurredAt: new Date(Date.now() - 3 * ${DAY_MS}).toISOString() });`);
    api.lose(sold);
    api.refusePush = (operations) =>
      operations.length > 0 && api.received.size > 0
        ? FakeApi.refuse(500, 'internal', 'ระบบขัดข้อง')
        : null;
    await syncNow();
    const pill = button('ส่งบิลเดิมซ้ำ 10 รายการ');
    await pill.waitFor();
    for (const width of [360, 600, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await pill.waitFor();
      await expectAccessible(page);
      await page.screenshot({ path: `test-results/ui/resend-pill-${width}.png` });
      await pill.click();
      const panel = page.getByRole('dialog', { name: 'การส่งข้อมูล' });
      await panel.getByText('กำลังส่งบิลเดิมขึ้นระบบอีกครั้ง ไม่ต้องขายซ้ำ เหลือ 10 รายการ').waitFor();
      expect(await panel.getByText(/ค้างเกิน 24 ชั่วโมง/).count()).toBe(0);
      await expectAccessible(page);
      await page.screenshot({ path: `test-results/ui/resend-panel-${width}.png` });
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
    }
    api.refusePush = () => null;
    await syncNow();
    await button('ส่งครบแล้ว').waitFor();
    expect(receivedInOrder()).toEqual(sold);
  });
});
