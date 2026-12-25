import type { BrowserContext, Page, Request } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { FakeApi, pairingCode } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';

const OWNER_PIN = '482915';
const PRACTICE = 'pos-practice';

let web: Awaited<ReturnType<typeof startWeb>>;
let context: BrowserContext;
let page: Page;
let api: FakeApi;
const pageErrors: Error[] = [];
const requests: Request[] = [];

beforeAll(async () => {
  web = await startWeb();
});
afterAll(() => web?.close());
beforeEach(async () => {
  pageErrors.length = 0;
  requests.length = 0;
  api = new FakeApi();
  api.hasSold = false;
  api.addProduct({ name: 'ลาเต้เย็น' });
  context = await web.browser.newContext({
    viewport: { width: 1280, height: 800 },
    reducedMotion: 'reduce',
  });
  context.setDefaultTimeout(10_000);
  await api.attach(context);
  context.on('request', (request) => requests.push(request));
  page = await newPage();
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
const button = (name: string | RegExp, target = page) =>
  target.getByRole('button', { name, exact: typeof name === 'string' });
const tab = (name: string) =>
  page.getByRole('navigation').getByRole('button', { name, exact: true });
const heading = (name: string) => page.getByRole('heading', { name, exact: true });
const bar = () => page.getByRole('region', { name: 'กำลังลองขาย', exact: true });
const closed = () => page.getByRole('region', { name: 'ปิดบิลทดสอบแล้ว', exact: true });
const search = () => page.getByRole('textbox', { name: 'ค้นหาสินค้า' });
const tile = (name: string) => page.locator('[class*="grid"] button').filter({ hasText: name });
/** ชุดทดสอบแตะเร็วกว่าคน การแตะที่เดิมทันทีจึงถูกนับเป็นการแตะซ้ำ */
const pauseTaps = () => page.waitForTimeout(550);

/** ใช้ข้อความ เพราะ Vitest แปลงคำสั่ง import ในฟังก์ชันให้เบราว์เซอร์อ่านไม่ได้ */
function run<T>(code: string): Promise<T> {
  return page.evaluate(`(async () => {
    const { deviceStore } = await import('/src/account/device-store.ts');
    const sync = await import('/src/sync/index.ts');
    const data = await import('/src/storage-test-data.ts');
    const { shopData, skipOpenShift } = await import('/src/sale-test-data.ts');
    const database = await deviceStore.database();
    ${code}
  })()`);
}
/** ทุกตารางของฐานจริง ยกเว้นเวลาที่ไม่ได้ต่อเน็ตซึ่งเดินเองตลอด */
const realData = () =>
  run<Record<string, unknown[]>>(`const all = {};
    for (const table of database.tables) all[table.name] = await table.toArray();
    all.state = all.state.filter(({ key }) => key !== 'sync');
    return all;`);
const databases = () =>
  page.evaluate(async () => (await indexedDB.databases()).map(({ name }) => name));

async function enterOwner() {
  await button(/^เจ้าของสมมติ/).click();
  for (const digit of OWNER_PIN) await button(digit).click();
}
/** เครื่องขายที่รับข้อมูลร้านแล้ว และเจ้าของใส่ PIN แล้ว */
async function openTill({ hasData = true, change = '' } = {}) {
  await page.goto(web.origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await page.getByLabel('รหัสจับคู่ 8 หลัก', { exact: true }).fill(pairingCode);
  await button('จับคู่เครื่อง').click();
  await heading('ใครกำลังขาย').waitFor();
  api.shopData = await run(`const page = shopData('cafe', data.testId(1, 1), 0); ${change}
    page.registers[0].id = '${api.registers[0]?.id}';
    return page;`);
  if (hasData) expect(await run('return sync.syncNow();')).toBe(true);
  await enterOwner();
}
async function startPractice() {
  await button('ลองขายบิลทดสอบ').click();
  await bar().waitFor();
}
/** คุกกี้ 25 บาท รับเงินสด 100 */
async function sellCookie() {
  await search().fill('คุกกี้');
  await tile('คุกกี้').click();
  if ((page.viewportSize()?.width ?? 0) < 960) await button(/^ดูบิล/).click();
  await pauseTaps();
  await button(/^รับเงิน/).click();
  await pauseTaps();
  await button('100').click();
  await button('ปิดบิล').click();
  await closed().waitFor();
  await pauseTaps();
}

it('ขายจนเห็นใบทดสอบตอนไม่มีเน็ต แล้วข้อมูลจริงไม่เปลี่ยนสักค่าและไม่มีอะไรส่งออก', async () => {
  await openTill();
  await run(`await skipOpenShift(database);
    await database.writeState('saleTab', 'other-tab');
    const line = { ...data.testCartLine(1), unitPriceSatang: 1000 };
    await database.writeState('cart', [line]);
    await database.writeState('docNumbers', { [data.testId(5, 1)]: 41 });
    await database.writeState('queue', [{ businessDate: '2026-12-25', last: 7 }]);
    await database.writeState('heldBills', [{ ...sync.EMPTY_CART, lines: [line],
      id: data.testId(20, 1), heldAt: '2026-12-25T01:00:00Z' }]);`);
  await heading('พร้อมขายแล้ว').waitFor();
  await context.setOffline(true);
  api.online = false;
  const before = await realData();
  await startPractice();

  // เริ่มจากบิลว่าง ไม่ต้องเปิดกะ และไม่เห็นบิลที่พักจริง
  await page.getByText('บิลยังว่าง').waitFor();
  expect(await button(/พักไว้/).count()).toBe(0);
  await search().fill('ลาเต้');
  await tile('ลาเต้เย็น').click();
  await button(/^ใส่บิล/).click();
  await button('พักบิล').click();
  await button(/พักไว้ 1 บิล/).waitFor();
  await sellCookie();
  await closed().getByText('75.00').waitFor();
  expect(await closed().innerText()).not.toMatch(/TEST|R01A|\d{6}/);

  await button('ดูใบทดสอบ').click();
  const slip = page.getByRole('dialog', { name: 'บิลทดสอบ' });
  await slip.getByRole('listitem').first().waitFor({ state: 'attached' });
  const texts = await slip.getByRole('listitem').allInnerTexts();
  expect(texts.slice(0, 3)).toEqual(['ร้านของชำสมมติ', 'บิลทดสอบ', 'ไม่ใช่หลักฐานรับเงิน']);
  expect(texts.join('\n')).not.toMatch(/ใบเสร็จ|ผู้เสียภาษี|ใบกำกับ|TEST|R01A/);
  await slip.getByRole('button', { name: 'ปิด' }).click();
  await pauseTaps();
  await button('ลองขายอีกบิล').click();
  await search().waitFor();

  await button('จบการลอง').click();
  await heading('พร้อมขายแล้ว').waitFor();
  await expect.poll(databases).not.toContain(PRACTICE);
  expect(await realData()).toEqual(before);

  api.online = true;
  await context.setOffline(false);
  await expect.poll(() => run('return sync.syncNow();')).toBe(true);
  expect(api.received.size).toBe(0);
  const bodies = requests.map((request) => request.postData() ?? '').join('\n');
  expect(bodies).not.toContain('order.create');
  expect(bodies).not.toContain('คุกกี้');
}, 60_000);

it('ไม่มีปุ่มพร้อมเพย์ แม้ร้านตั้งไว้แล้ว', async () => {
  await openTill();
  await startPractice();
  await search().fill('คุกกี้');
  await tile('คุกกี้').click();
  await button(/^รับเงิน/).click();
  await button('พอดี').waitFor();
  await page.getByText('โอน', { exact: true }).waitFor();
  expect(await page.getByText('พร้อมเพย์', { exact: true }).count()).toBe(0);
  const saved = await page.evaluate(async (name) => {
    const opened = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
    });
    const rows = await new Promise((resolve) => {
      const request = opened.transaction(['shops', 'staff']).objectStore('shops').getAll();
      request.onsuccess = () => resolve(request.result);
    });
    opened.close();
    return JSON.stringify(rows);
  }, PRACTICE);
  expect(saved).not.toContain('0000000000001');
});

it('ปิดแอปกลางบิลแล้วเปิดใหม่ เจอหน้าปกติ ฐานลองขายถูกลบ และขายจริงได้เลข 1', async () => {
  await openTill();
  await run('await skipOpenShift(database);');
  await startPractice();
  await sellCookie();
  await button('ลองขายอีกบิล').click();
  await tile('คุกกี้').click();
  expect(await databases()).toContain(PRACTICE);

  await page.reload();
  await heading('ใครกำลังขาย').waitFor();
  await expect.poll(databases).not.toContain(PRACTICE);
  await enterOwner();
  await button('เริ่มขายจริง').click();
  await page.getByText('บิลยังว่าง').waitFor();
  expect(await bar().count()).toBe(0);
  await search().fill('คุกกี้');
  await tile('คุกกี้').click();
  await button(/^รับเงิน/).click();
  await pauseTaps();
  await button('พอดี').click();
  await button('ปิดบิล').click();
  await page.getByRole('region', { name: 'ปิดบิลแล้ว' }).getByText('R01A-000001').waitFor();
  await expect.poll(() => api.received.size).toBe(1);
}, 60_000);

it('ค่าสมาชิกหมดและเครื่องไม่ได้ต่อเน็ตนานก็ยังลองได้', async () => {
  await openTill({
    change: `page.context.entitlement = { plan: 'month', paidUntil: '2026-01-01', graceDays: 7 };`,
  });
  await run(`const record = await database.readState('sync');
    await database.writeState('sync', { ...record, offlineMs: 60 * 86_400_000 });`);
  await startPractice();
  await sellCookie();
});

it('รอข้อมูลร้านจนครบแล้วเปิดเอง', async () => {
  api.overrides.set('GET /v1/sync/pull', { status: 500, json: { code: 'internal' } });
  await openTill({ hasData: false });
  await startPractice();
  await page.getByText('กำลังรับข้อมูลร้าน').waitFor();
  api.overrides.clear();
  await run('return sync.syncNow();');
  await search().waitFor();
});

it('พื้นที่เต็มบอกเหตุผล ไม่ทิ้งฐานค้าง และลองใหม่ได้', async () => {
  await openTill();
  await page.evaluate((name) => {
    const { add } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.add = function (...args) {
      if (this.transaction.db.name === name) {
        IDBObjectStore.prototype.add = add;
        throw new DOMException('เต็ม', 'QuotaExceededError');
      }
      return add.apply(this, args);
    };
  }, PRACTICE);
  await startPractice();
  await page.getByRole('alert').getByText('พื้นที่ในเครื่องเต็ม').waitFor();
  await expect.poll(databases).not.toContain(PRACTICE);
  await button('ลองใหม่').click();
  await search().waitFor();
});

it('ลองพร้อมกันสองแท็บไม่ได้ อีกแท็บเปิดแอปแล้วไม่ลบของแท็บที่ลองอยู่', async () => {
  await openTill();
  await startPractice();
  await search().waitFor();
  const first = page;
  page = await newPage();
  await page.goto(web.origin);
  await enterOwner();
  await startPractice();
  await page.getByText('กำลังลองขายอยู่ในอีกแท็บ').waitFor();
  await button('จบการลอง').click();

  page = first;
  await page.bringToFront();
  await sellCookie();
});

it('เปิดจากแท็บร้านได้หลังร้านขายจริงแล้ว และกลับมาที่เดิม', async () => {
  api.hasSold = true;
  await openTill();
  await tab('ร้าน').click();
  await button('เปิดการลองขาย').click();
  await search().waitFor();
  await button('จบการลอง').click();
  await heading('ร้าน').waitFor();
});

it('มือถือที่ไม่ได้จับคู่ไม่มีปุ่ม และบอกให้ทำที่เครื่องขาย', async () => {
  api.enrollDevice();
  api.signInAs('otp');
  api.me.device = null;
  await page.goto(web.origin);
  await page.getByText('ลองขายหรือเริ่มขาย').waitFor();
  expect(await button('ลองขายบิลทดสอบ').count()).toBe(0);
  await tab('ร้าน').click();
  await page.getByRole('switch', { name: 'ใช้เลขคิว' }).waitFor();
  expect(await button('เปิดการลองขาย').count()).toBe(0);
});

it('แตะซ้ำที่ปุ่มเปิดและจบ ไม่กดสิ่งที่ขึ้นมาแทน', async () => {
  await openTill();
  await button('ลองขายบิลทดสอบ').dblclick();
  await page.getByText('บิลยังว่าง').waitFor();
  await pauseTaps();
  await button('จบการลอง').dblclick();
  await heading('พร้อมขายแล้ว').waitFor();
});

it('ทุกจอบอกว่ากำลังลองขาย ไม่ล้น และผ่านตัวตรวจ', async () => {
  await openTill();
  await heading('พร้อมขายแล้ว').waitFor();
  const everySize = async (name: string, isPractising = true) => {
    await page.evaluate(() => document.fonts.ready);
    for (const width of [360, 600, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      for (const size of ['150%', '']) {
        await page.evaluate((value) => {
          document.documentElement.style.fontSize = value;
        }, size);
        await expectAccessible(page);
        if (isPractising) expect(await bar().isVisible()).toBe(true);
      }
      await page.screenshot({ path: `test-results/ui/practice-${name}-${width}.png` });
    }
    await page.setViewportSize({ width: 360, height: 800 });
  };
  await everySize('start', false);
  await startPractice();
  await search().fill('คุกกี้');
  await tile('คุกกี้').click();
  await everySize('sale');
  await button(/^ดูบิล/).click();
  await pauseTaps();
  await button(/^รับเงิน/).click();
  await button('100').click();
  await everySize('payment');
  await button('ปิดบิล').click();
  await closed().waitFor();
  await everySize('closed');
  await button('ดูใบทดสอบ').click();
  await page
    .getByRole('dialog', { name: 'บิลทดสอบ' })
    .getByRole('listitem')
    .first()
    .waitFor({ state: 'attached' });
  await page.screenshot({ path: 'test-results/ui/practice-receipt-360.png' });
}, 120_000);
