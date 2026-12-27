import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { FakeApi } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';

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
  context = await web.browser.newContext({
    viewport: { width: 1280, height: 800 },
    reducedMotion: 'reduce',
  });
  context.setDefaultTimeout(10_000);
  await api.attach(context);
  page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error));
});
afterEach(async () => {
  await context.close();
  expect(pageErrors).toEqual([]);
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const field = (label: string) => page.getByLabel(label, { exact: true });
const heading = (name: string) => page.getByRole('heading', { name, exact: true });
const useSwitch = () => page.getByRole('switch', { name: 'ใช้โต๊ะ' });
const alert = () => page.getByRole('alert');
const rows = async () =>
  (await page.getByRole('listitem').locator('strong').allTextContents()).join(' ');
const names = () => api.tables.map(({ name }) => name);
const posts = () => api.calls.filter((call) => call === 'POST /v1/tables').length;

const openShopTab = () =>
  page.getByRole('navigation').getByRole('button', { name: 'ร้าน', exact: true }).click();
async function openCard() {
  api.signInAs('otp');
  await page.goto(web.origin);
  await openShopTab();
  await useSwitch().waitFor();
}
async function openPage() {
  api.usesTables = true;
  await openCard();
  // แป้นพิมพ์ไม่ติดตัวกันแตะซ้ำ ชุดทดสอบจึงกดปุ่มถัดไปได้ทันที
  await button('จัดการโต๊ะ').press('Enter');
  await heading('จัดการโต๊ะ').waitFor();
}
/** จอ 360, 600 และ 1280 px ทั้งตัวหนังสือปกติและใหญ่ */
async function everySize(name: string) {
  await page.evaluate(() => document.fonts.ready);
  for (const width of [360, 600, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const size of ['150%', '']) {
      await page.evaluate((value) => {
        document.documentElement.style.fontSize = value;
      }, size);
      await expectAccessible(page);
    }
    await page.screenshot({ path: `test-results/ui/tables-${name}-${width}.png` });
  }
}

it('เปิดสวิตช์ เพิ่มเป็นช่วง แล้วเห็นตามลำดับ', async () => {
  await openCard();
  expect(await button('จัดการโต๊ะ').count()).toBe(0);
  await useSwitch().click();
  await page.getByText('ยังไม่มีโต๊ะ เพิ่มโต๊ะก่อนเริ่มใช้').waitFor();
  expect(api.usesTables).toBe(true);
  await everySize('card');

  await button('จัดการโต๊ะ').press('Enter');
  await button('เพิ่มโต๊ะ').click();
  await field('เลขสุดท้าย').fill('12');
  await page.getByText('ได้ โต๊ะ 1 ถึง โต๊ะ 12').waitFor();
  await field('โซน').fill('ในร้าน');
  await everySize('add');
  await button('เพิ่ม 12 โต๊ะ').click();
  await button('แก้ โต๊ะ 12').waitFor();
  expect(api.tables).toHaveLength(12);
  expect(api.tables.every(({ zone }) => zone === 'ในร้าน')).toBe(true);
  await everySize('list');

  // ครั้งถัดไปเสนอเลขต่อ และเพิ่มโต๊ะที่มีแต่ชื่อได้
  await button('เพิ่มโต๊ะ').click();
  expect(await field('เลขแรก').inputValue()).toBe('13');
  await field('ชื่อขึ้นต้น').fill('บาร์');
  await field('เลขแรก').fill('');
  await button('เพิ่ม 1 โต๊ะ').click();
  await button('แก้ บาร์').waitFor();
  await page.getByRole('main').getByRole('button', { name: 'ร้าน', exact: true }).click();
  await page.getByText('13 โต๊ะ').waitFor();
});

it('เน็ตหลุดหลังส่ง กดซ้ำแล้วไม่ได้โต๊ะซ้ำ และชื่อซ้ำบอกให้เปลี่ยน', async () => {
  await openPage();
  await button('เพิ่มโต๊ะ').click();
  await field('เลขสุดท้าย').fill('3');
  api.loseReplyTo = 'POST /v1/tables';
  await button('เพิ่ม 3 โต๊ะ').click();
  await alert().waitFor();
  expect(await field('เลขสุดท้าย').inputValue()).toBe('3');
  await button('เพิ่ม 3 โต๊ะ').click();
  await button('แก้ โต๊ะ 3').waitFor();
  expect([posts(), names()]).toEqual([2, ['โต๊ะ 1', 'โต๊ะ 2', 'โต๊ะ 3']]);

  await button('เพิ่มโต๊ะ').click();
  await field('เลขแรก').fill('3');
  await button('เพิ่ม 1 โต๊ะ').click();
  await alert().getByText('มี “โต๊ะ 3” อยู่แล้ว').waitFor();
  expect(names()).toHaveLength(3);
});

it('เน็ตหลุดหลังส่งแล้วแก้โซนก่อนกดซ้ำ บอกว่าเพิ่มไปแล้วและแสดงรายการจริง', async () => {
  await openPage();
  await button('เพิ่มโต๊ะ').click();
  await field('เลขสุดท้าย').fill('2');
  api.loseReplyTo = 'POST /v1/tables';
  await button('เพิ่ม 2 โต๊ะ').click();
  await alert().waitFor();
  await field('โซน').fill('สวน');
  await button('เพิ่ม 2 โต๊ะ').click();
  await alert().getByText('เพิ่มโต๊ะชุดนี้ไปก่อนแล้ว').waitFor();
  await button('แก้ โต๊ะ 2').waitFor();
  expect(await heading('เพิ่มโต๊ะ').count()).toBe(0);
  expect(api.tables.map(({ zone }) => zone)).toEqual([null, null]);
  await everySize('already-added');
});

it('แก้ชื่อ โซน และลำดับได้ และเลิกใช้ต้องยืนยัน', async () => {
  for (const name of ['โต๊ะ 1', 'โต๊ะ 2', 'โต๊ะ 3']) api.addTable(name);
  await openPage();
  expect(await button('เลื่อนขึ้น โต๊ะ 1').isDisabled()).toBe(true);
  await button('เลื่อนขึ้น โต๊ะ 3').click();
  await expect.poll(rows).toBe('โต๊ะ 1 โต๊ะ 3 โต๊ะ 2');

  await button('แก้ โต๊ะ 1').click();
  await field('ชื่อโต๊ะ').fill('  ');
  expect(await button('บันทึก').isDisabled()).toBe(true);
  await field('ชื่อโต๊ะ').fill('ริมน้ำ');
  await field('โซน').fill('สวน');
  await everySize('edit');
  await button('บันทึก').click();
  await button('แก้ ริมน้ำ').waitFor();
  expect(api.tables[0]).toMatchObject({ name: 'ริมน้ำ', zone: 'สวน' });

  await button('แก้ โต๊ะ 2').click();
  await button('เลิกใช้โต๊ะนี้').press('Enter');
  expect(names()).toHaveLength(3);
  await everySize('archive');
  await button('เลิกใช้').click();
  await button('แก้ โต๊ะ 2').waitFor({ state: 'detached' });
  expect(names()).toEqual(['ริมน้ำ', 'โต๊ะ 3']);
});

it('มีคนแก้ก่อน เห็นค่าล่าสุดแล้วกดอีกครั้งได้ และคำตอบที่หายไม่ทำให้ค้าง', async () => {
  const table = api.addTable('โต๊ะ 1');
  await openPage();
  await button('แก้ โต๊ะ 1').click();
  Object.assign(table, { name: 'ของคนอื่น', rev: table.rev + 50 });
  await field('ชื่อโต๊ะ').fill('ของเรา');
  await button('บันทึก').click();
  await alert().getByText('มีคนแก้โต๊ะก่อนคุณ').waitFor();
  await heading('แก้ ของคนอื่น').waitFor();
  expect(await field('ชื่อโต๊ะ').inputValue()).toBe('ของเรา');
  api.loseReplyTo = `PATCH /v1/tables/${table.id}`;
  await button('บันทึก').click();
  await expect.poll(names).toEqual(['ของเรา']);
  await alert().getByText('ต่อเซิร์ฟเวอร์ไม่ได้').waitFor();
  await button('บันทึก').click();
  await button('แก้ ของเรา').waitFor();

  await button('แก้ ของเรา').click();
  await button('เลิกใช้โต๊ะนี้').press('Enter');
  api.loseReplyTo = `PATCH /v1/tables/${table.id}`;
  await button('เลิกใช้').click();
  await alert().waitFor();
  await button('เลิกใช้').click();
  await page.getByText('ยังไม่มีโต๊ะ').waitFor();
  expect(names()).toEqual([]);
});

it('โหลดไม่สำเร็จบอกสาเหตุและลองใหม่ได้', async () => {
  api.signInAs('otp');
  await page.goto(web.origin);
  await page.getByRole('navigation').waitFor();
  api.overrides.set('GET /v1/tables', FakeApi.refuse(500, 'internal', 'ระบบขัดข้อง'));
  await openShopTab();
  await alert().getByText('ต่อเซิร์ฟเวอร์ไม่ได้').waitFor();
  api.overrides.delete('GET /v1/tables');
  await button('ลองใหม่').click();
  await useSwitch().waitFor();
});

it('เปิดคิดค่าบริการได้ 10% ก่อน เปลี่ยนอัตราหรือปิดได้ และไม่มีการ์ดเมื่อไม่ใช้โต๊ะ', async () => {
  await openCard();
  const chargeSwitch = page.getByRole('switch', { name: 'คิดค่าบริการ' });
  expect(await chargeSwitch.count()).toBe(0);
  await useSwitch().click();
  await chargeSwitch.click();
  await page.getByText('ลูกค้าจ่าย 550.00').waitFor();
  await page.getByText('ติดป้ายบอกค่าบริการให้ลูกค้าเห็นก่อนสั่ง').waitFor();
  expect(api.serviceChargeBp).toBe(1000);
  await everySize('service-charge');
  await page.getByText('5%', { exact: true }).click();
  await page.getByText('ลูกค้าจ่าย 525.00').waitFor();
  expect(api.serviceChargeBp).toBe(500);
  await chargeSwitch.click();
  await page.getByText('ลูกค้าจ่าย').waitFor({ state: 'detached' });
  expect(api.serviceChargeBp).toBe(0);
  expect(api.usesTables).toBe(true);
});
