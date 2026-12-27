import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeApi, pairingCode } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';

/** นาฬิกาของชุดทดสอบคือเวลาจริงของเซิร์ฟเวอร์ ส่วนนาฬิกาในหน้าเว็บคือนาฬิกาเครื่องที่ตั้งผิด */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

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
  api.staff.push({
    id: '00000000-0000-4000-8000-000000000012',
    name: 'ฝน',
    role: 'cashier',
    pin: '7316',
  });
  context = await web.browser.newContext({ viewport: { width: 1280, height: 800 } });
  context.setDefaultTimeout(10_000);
  await api.attach(context);
  page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error));
});
afterEach(async () => {
  await context.close();
  expect(pageErrors).toEqual([]);
});

const button = (name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const heading = (name: string) => page.getByRole('heading', { name, exact: true });
const confirmTitle = () => heading('ตอนนี้วันและเวลานี้ใช่ไหม');
const enterTitle = () => heading('ใส่วันและเวลาตอนนี้');
/** กดเร็วเท่าชุดทดสอบถูกนับเป็นการกดซ้ำ */
const pause = () => page.waitForTimeout(500);

function run<T>(code: string): Promise<T> {
  return page.evaluate(`(async () => {
    const { deviceStore } = await import('/src/account/device-store.ts');
    const sync = await import('/src/sync/index.ts');
    const { testId } = await import('/src/storage-test-data.ts');
    const { shopData } = await import('/src/sale-test-data.ts');
    const database = await deviceStore.database();
    ${code}
  })()`);
}

const setClock = (wrongMs: number) => page.clock.setSystemTime(Date.now() + wrongMs);

/** จับคู่และรู้เวลาจากเซิร์ฟเวอร์แล้ว โดยนาฬิกาเครื่องต่างจากเวลาจริงตาม `wrongMs` ตั้งแต่ก่อนเปิดแอป */
async function openShop(wrongMs = 0) {
  await page.clock.install({ time: Date.now() + wrongMs });
  await page.goto(web.origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await page.getByText(/^เปิดการตั้งวันที่และเวลาอัตโนมัติ/).waitFor();
  await page.getByLabel('รหัสจับคู่ 8 หลัก').fill(pairingCode);
  await button('จับคู่เครื่อง').click();
  await heading('ใครกำลังขาย').waitFor();
  api.shopData = await run(`return shopData('vat', testId(1, 1), 0);`);
  expect(await run('return sync.syncNow();')).toBe(true);
}
async function enter() {
  await button(/^ฝน/).click();
  for (const digit of '7316') await button(digit).click();
}
async function openShift() {
  await enter();
  await button('เปิดกะและเริ่มขาย').click();
  await button(/โซดา/).first().waitFor();
}
async function closeApp(wrongMs: number) {
  await page.goto('about:blank');
  await setClock(wrongMs);
  await page.goto(web.origin);
}
const addSoda = () => button(/โซดา/).first().click();
async function pay() {
  await button(/^รับเงิน/).click();
  await pause();
  await button('พอดี').click();
  await button('ปิดบิล').click();
  await page.getByRole('region', { name: 'ปิดบิลแล้ว' }).waitFor();
  await pause();
  await button('ขายบิลต่อไป').click();
  await pause();
}
async function sell() {
  await addSoda();
  await pause();
  await pay();
}
/** เวลาของงานทุกงานในเครื่องต่างจากเวลาจริงกี่มิลลิวินาที */
async function errors(): Promise<number[]> {
  const times = await run<string[]>(`
    return (await database.operations.toArray()).map(({ occurredAt }) => occurredAt);`);
  return times.map((time) => Date.parse(time) - Date.now());
}
async function expectRightTimes(count: number) {
  const found = await errors();
  expect(found).toHaveLength(count);
  for (const error of found) expect(Math.abs(error)).toBeLessThan(60_000);
}
const thaiDate = (time: number) =>
  new Date(time + 7 * HOUR_MS).toISOString().slice(0, 16).split('T') as [string, string];
async function typeTime(time: number) {
  const [date, clock] = thaiDate(time);
  await page.getByLabel('วันที่').fill(date);
  await page.getByLabel('เวลา', { exact: true }).fill(clock);
}

async function checkSizes() {
  for (const size of ['large', '']) {
    await page.evaluate((value) => {
      if (value) document.documentElement.dataset.textSize = value;
      else delete document.documentElement.dataset.textSize;
    }, size);
    await expectAccessible(page);
  }
}

describe('ตั้งนาฬิกาผิดก่อนเปิดแอป', () => {
  it.each([365, -365])('ผิด %i วัน กะและบิลได้เวลาจริง ทั้งมีเน็ตและหลังเปิดใหม่ตอนไม่มีเน็ต', async (days) => {
    await openShop(days * DAY_MS);
    await enter();
    const year = new Intl.DateTimeFormat('th-TH', { year: 'numeric', timeZone: 'Asia/Bangkok' })
      .formatToParts(Date.now())
      .find(({ type }) => type === 'year')?.value;
    await page.getByText(new RegExp(`${year} เวลา \\d\\d:\\d\\d น\\.`)).waitFor();
    await page.screenshot({ path: `test-results/ui/wrong-clock-open-shift-${days}.png` });
    await button('เปิดกะและเริ่มขาย').click();
    await sell();
    await expectRightTimes(2);

    api.online = false;
    await page.reload();
    await enter();
    await sell();
    await expectRightTimes(3);
    expect(await confirmTitle().or(enterTitle()).count()).toBe(0);
  });
});

describe('นาฬิกาเปลี่ยนตอนไม่มีเน็ต', () => {
  it('ถอยหลังระหว่างเปิดหน้าขาย บิลถัดไปยังได้เวลาจริงและไม่ถาม', async () => {
    await openShop();
    await openShift();
    api.online = false;
    await addSoda();
    await setClock(-30 * DAY_MS);
    await pause();
    await pay();
    await expectRightTimes(2);
  });

  it('เดินหน้าระหว่างเปิดหน้าขาย ถามเวลา ใส่นอกช่วงไม่ได้ และบิลที่ทำอยู่ไม่หาย', async () => {
    await openShop();
    await openShift();
    api.online = false;
    await addSoda();
    await setClock(5 * HOUR_MS);
    await confirmTitle().waitFor({ timeout: 25_000 });
    await page.setViewportSize({ width: 360, height: 640 });
    await checkSizes();
    await page.screenshot({ path: 'test-results/ui/wrong-clock-confirm-360.png' });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await confirmTitle().waitFor();
    await button('ไม่ใช่ ใส่เวลาเอง').click();
    await enterTitle().waitFor();

    await button('ใช้เวลานี้').click();
    await page.getByText('ใส่วันที่และเวลาให้ครบ').waitFor();
    for (const wrong of [365 * DAY_MS, -365 * DAY_MS, 3 * DAY_MS, -HOUR_MS]) {
      await typeTime(Date.now() + wrong);
      await page.keyboard.press('Enter');
      await page.locator('[aria-invalid]').waitFor();
      await page.getByText('ใส่ได้ตั้งแต่').waitFor();
      expect(await enterTitle().count()).toBe(1);
    }
    await checkSizes();
    await page.screenshot({ path: 'test-results/ui/wrong-clock-enter-360.png' });
    await typeTime(Date.now());
    await page.keyboard.press('Enter');
    await enterTitle().waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1280, height: 800 });
    await pay();
    await expectRightTimes(2);
  });

  it('แท็บที่ซ่อนอยู่ใช้เวลาที่อีกแท็บเพิ่งยืนยัน', async () => {
    await openShop();
    await openShift();
    const hidden = await context.newPage();
    await hidden.goto(web.origin);
    await hidden.getByRole('button', { name: /^ฝน/ }).waitFor();
    const show = (state: string) =>
      hidden.evaluate((value) => {
        Object.defineProperty(document, 'visibilityState', { value, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);
    await show('hidden');
    api.online = false;
    await setClock(5 * HOUR_MS);
    await confirmTitle().waitFor({ timeout: 25_000 });
    await button('ไม่ใช่ ใส่เวลาเอง').click();
    await typeTime(Date.now());
    await button('ใช้เวลานี้').click();
    await enterTitle().waitFor({ state: 'hidden' });
    await show('visible');
    const time = await hidden.evaluate(
      `import('/src/sync/index.ts').then((sync) => sync.recordTime())`,
    );
    expect(Math.abs(Date.parse(String(time)) - Date.now())).toBeLessThan(60_000);
  });

  it('ถอยหลังระหว่างปิดแอป ให้ใส่เวลา ต่อเน็ตแล้วไม่ต้องใส่', async () => {
    await openShop();
    await openShift();
    api.online = false;
    await closeApp(-3 * HOUR_MS);
    await enter();
    await enterTitle().waitFor();
    api.online = true;
    await button('ลองต่อเน็ตอีกครั้ง').click();
    await enterTitle().waitFor({ state: 'hidden' });
    await sell();
    await expectRightTimes(2);
  });

  it('ไม่ได้เปิดแอปเกิน 24 ชั่วโมง ยืนยันเวลาที่แอปเสนอแล้วขายต่อได้', async () => {
    await openShop();
    await openShift();
    api.online = false;
    await closeApp(25 * HOUR_MS);
    await enter();
    await confirmTitle().waitFor();
    await button('ใช่ เวลานี้ถูก').click();
    await confirmTitle().waitFor({ state: 'hidden' });
    await sell();
    const sold = (await errors()).at(-1) ?? 0;
    expect(Math.abs(sold - 25 * HOUR_MS)).toBeLessThan(60_000);
  });

  it('พักหน้าจอ 8 ชั่วโมง เวลาไม่ช้าลงและไม่ถาม', async () => {
    await openShop();
    await openShift();
    api.online = false;
    const setVisibility = (state: string) =>
      page.evaluate((value) => {
        Object.defineProperty(document, 'visibilityState', { value, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);
    await setVisibility('hidden');
    await setClock(8 * HOUR_MS);
    await setVisibility('visible');
    await pause();
    if (await button(/^ฝน/).count()) await enter();
    await sell();
    const sold = (await errors()).at(-1) ?? 0;
    expect(Math.abs(sold - 8 * HOUR_MS)).toBeLessThan(60_000);
  });
});

it('มีเน็ต นาฬิกาเปลี่ยนระหว่างปิดแอปหรือขณะขาย ถามเซิร์ฟเวอร์เองและไม่ถามคนขาย', async () => {
  await openShop();
  await openShift();
  await closeApp(-40 * DAY_MS);
  await enter();
  await sell();
  await setClock(40 * DAY_MS);
  await heading('กำลังเช็กเวลา').waitFor({ state: 'hidden' });
  await sell();
  await expectRightTimes(3);
  expect(await confirmTitle().or(enterTitle()).count()).toBe(0);
});

it.each([
  { online: false, hours: 5 },
  { online: false, hours: 365 * 24 },
  { online: true, hours: 365 * 24 },
])(
  'ปิดบิลทันทีหลังนาฬิกาเดินหน้า $hours ชั่วโมง (มีเน็ต: $online) บิลยังไม่ปิดจนรู้เวลาจริง',
  async ({ online, hours }) => {
    await openShop();
    await openShift();
    api.online = online;
    await addSoda();
    await button(/^รับเงิน/).click();
    await pause();
    await button('พอดี').click();
    await setClock(hours * HOUR_MS);
    await button('ปิดบิล').click();
    await page.getByText('ยังไม่ได้ปิดบิล').waitFor();
    expect(await errors()).toHaveLength(1);
    if (!online) {
      await confirmTitle().or(enterTitle()).waitFor();
      if (await confirmTitle().count()) await button('ไม่ใช่ ใส่เวลาเอง').click();
      await typeTime(Date.now());
      await button('ใช้เวลานี้').click();
      await enterTitle().waitFor({ state: 'hidden' });
    }
    await heading('กำลังเช็กเวลา').waitFor({ state: 'hidden' });
    await pause();
    await button('ปิดบิล').click();
    await page.getByRole('region', { name: 'ปิดบิลแล้ว' }).waitFor();
    await expectRightTimes(2);
  },
);
