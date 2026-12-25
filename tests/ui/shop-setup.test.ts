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
  api.hasSold = false;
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

const button = (name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const tab = (name: string) =>
  page.getByRole('navigation').getByRole('button', { name, exact: true });
const field = (label: string) => page.getByLabel(label, { exact: true });
const heading = (name: string) => page.getByRole('heading', { name, exact: true });
const alert = () => page.getByRole('alert');
const row = (text: string) => page.getByRole('listitem').filter({ hasText: text });
const names = () => api.catalog.products.map(({ name }) => name);
const imports = () => api.calls.filter((call) => call === 'POST /v1/product-imports').length;

/** เจ้าของบนมือถือที่ไม่ได้จับคู่ */
async function openAsOwner() {
  api.signInAs('otp');
  await page.goto(web.origin);
}
/** เจ้าของบนเครื่องขาย */
async function openOnTill() {
  api.enrollDevice();
  api.signInAs('otp');
  api.me.device = null;
  await page.goto(web.origin);
}
async function openStarter() {
  await openAsOwner();
  await button('ไปต่อ').click();
  await heading('เมนูตัวอย่าง').waitFor();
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
    await page.screenshot({ path: `test-results/ui/setup-${name}-${width}.png`, fullPage: true });
  }
}

it('ทุกหน้าไม่ล้นและผ่านตัวตรวจ', async () => {
  await openAsOwner();
  await heading('เพิ่มสินค้าก่อนเริ่มขาย').waitFor();
  await everySize('choose');
  await button('ไปต่อ').click();
  await field('ราคา ลาเต้เย็น (บาท)').fill('ฟรี');
  await field('ชื่อเมนู ชาไทยเย็น').fill('ลาเต้เย็น');
  await field('เพิ่ม มอคค่าเย็น').uncheck();
  await everySize('starter');
  await field('ราคา ลาเต้เย็น (บาท)').fill('60');
  await field('ชื่อเมนู ชาไทยเย็น').fill('ชาไทย');
  await button('เพิ่ม 11 รายการ').click();
  await heading('เหลือจับคู่เครื่องขาย').waitFor();
  await everySize('list');
  await tab('ร้าน').click();
  await page.getByRole('switch', { name: 'ใช้เลขคิว' }).waitFor();
  await everySize('shop');
}, 120_000);

it('ร้านกาแฟแก้ เอาออก แล้วเพิ่มเมนูตัวอย่างพร้อมหมวดและตัวเลือกในครั้งเดียว', async () => {
  await openStarter();
  await field('ชื่อเมนู ลาเต้เย็น').fill('ลาเต้สูตรร้าน');
  await field('ราคา ลาเต้เย็น (บาท)').fill('72.50');
  await field('เพิ่ม บราวนี่').uncheck();
  expect(names(), 'ก่อนกดเพิ่มไม่มีอะไรถูกบันทึก').toEqual([]);
  await button('เพิ่ม 11 รายการ').click();

  // กลับมาหน้าเริ่มต้นและรู้ว่ามีสินค้าแล้ว
  await row('สินค้า').getByText('11 รายการ').waitFor();
  const latte = api.catalog.products.find(({ name }) => name === 'ลาเต้สูตรร้าน');
  expect(latte).toMatchObject({ priceSatang: 7250, trackStock: false, costSatang: null });
  expect(latte?.modifierGroupIds).toHaveLength(3);
  expect(names()).not.toContain('บราวนี่');
  expect(api.catalog.categories.map(({ name }) => name)).toEqual(['กาแฟ', 'ชาและนม', 'ขนม']);
  expect(imports()).toBe(1);
});

it('เน็ตหลุดหลังส่ง รายการล็อกไว้ กดซ้ำแล้วไม่ซ้ำ', async () => {
  await openStarter();
  await field('เพิ่ม บราวนี่').uncheck();
  api.loseReplyTo = 'POST /v1/product-imports';
  await button('เพิ่ม 11 รายการ').click();
  await alert().getByText('ยังไม่รู้ว่านำเข้าสำเร็จหรือไม่').waitFor();
  expect(await field('ชื่อเมนู ลาเต้เย็น').isDisabled()).toBe(true);
  expect(await field('เพิ่ม บราวนี่').isDisabled()).toBe(true);
  await button('เริ่มต้น').last().click();
  await page.getByText('ส่งค่าไปแล้วแต่ยังไม่รู้ผล').waitFor();
  await button('อยู่หน้านี้ต่อ').click();

  await button('ลองเพิ่มอีกครั้ง').click();
  await row('สินค้า').getByText('11 รายการ').waitFor();
  expect(imports()).toBe(2);
  expect(names()).toHaveLength(11);
});

it('มีคนเพิ่มชื่อเดียวกันระหว่างเลือก ตรวจใหม่แล้วกดเพิ่มที่เหลือได้', async () => {
  await openStarter();
  api.addProduct({ name: 'ลาเต้เย็น', priceSatang: 9900 });
  api.overrides.set('POST /v1/product-imports', {
    status: 409,
    json: { code: 'import_conflict', message: 'มีคนแก้สินค้าก่อนคุณ', requestId: 'req-1' },
  });
  await button('เพิ่ม 12 รายการ').click();
  await alert().getByText('มีคนแก้สินค้าก่อนคุณ').waitFor();
  await page.getByText('มีในร้านแล้ว ไม่เพิ่มซ้ำ').waitFor();
  api.overrides.clear();
  await button('เพิ่ม 11 รายการ').click();
  await row('สินค้า').getByText('12 รายการ').waitFor();
  expect(names().filter((name) => name === 'ลาเต้เย็น')).toHaveLength(1);
  expect(api.catalog.products[0]?.priceSatang).toBe(9900);
});

it('ช่องที่ผิดกดเพิ่มไม่ได้ และย้อนกลับถามก่อนทิ้ง', async () => {
  await openStarter();
  await field('ราคา ลาเต้เย็น (บาท)').fill('');
  await page.getByText('ใส่ราคาเป็นตัวเลข').waitFor();
  await button('เพิ่ม 11 รายการ').click({ force: true });
  expect(imports()).toBe(0);
  await button('เริ่มต้น').last().click();
  await button('ทิ้งที่แก้แล้วออก').click();
  await heading('เพิ่มสินค้าก่อนเริ่มขาย').waitFor();
  expect(names()).toEqual([]);
});

it('ไม่มีเน็ตแก้รายการไว้ได้ เน็ตกลับมาแล้วเพิ่มได้', async () => {
  await openStarter();
  await context.setOffline(true);
  await page.getByText('กดเพิ่มได้เมื่อเน็ตกลับมา').waitFor();
  await field('ราคา ลาเต้เย็น (บาท)').fill('70');
  await button('เพิ่ม 12 รายการ').click({ force: true });
  expect(imports()).toBe(0);
  await context.setOffline(false);
  await page.getByText('กดเพิ่มได้เมื่อเน็ตกลับมา').waitFor({ state: 'detached' });
  expect(await field('ราคา ลาเต้เย็น (บาท)').inputValue()).toBe('70');
  await button('เพิ่ม 12 รายการ').click();
  await row('สินค้า').getByText('12 รายการ').waitFor();
});

it('ร้านประเภทอื่นไม่มีเมนูกาแฟ เพิ่มเองหนึ่งตัวแล้วกลับมาหน้าเริ่มต้น', async () => {
  api.businessType = 'retail';
  await openAsOwner();
  await heading('เพิ่มสินค้าก่อนเริ่มขาย').waitFor();
  expect(await button(/เมนูร้านกาแฟ/).count()).toBe(0);
  await button(/^นำเข้าจาก Excel/).click();
  await button('ไปต่อ').click();
  await heading('นำเข้าจาก Excel').waitFor();
  await button('เริ่มต้น').last().click();

  await button(/^เพิ่มเองทีละรายการ/).click();
  await button('ไปต่อ').click();
  await heading('เพิ่มสินค้า').waitFor();
  await field('ชื่อสินค้า').fill('สบู่');
  await field('ราคาขาย').fill('20');
  await button('บันทึก').click();
  await row('สินค้า').getByText('1 รายการ').waitFor();
});

it('แถวบอกว่าอะไรตั้งแล้ว อะไรข้ามได้ และพาไปหน้าที่ตั้ง', async () => {
  api.addProduct({ name: 'ลาเต้' });
  await openAsOwner();
  await heading('เหลือจับคู่เครื่องขาย').waitFor();
  await row('พร้อมเพย์').getByText('ข้ามได้ รับเงินสดก่อน').waitFor();
  await row('พนักงาน').getByText('ข้ามได้ ขายคนเดียวได้').waitFor();
  await row('เลขผู้เสียภาษี').getByText('กฎหมายกำหนดให้มีบนใบเสร็จ').waitFor();
  await button('ใส่เลขผู้เสียภาษี').click();
  await heading('ข้อมูลผู้เสียภาษี').waitFor();
  await tab('เริ่มต้น').click();
  await button('จับคู่').click();
  await heading('เครื่องขาย').waitFor();

  api.promptpay = { id: '0000000000001', accountName: 'ร้านสมมติ' };
  api.staff.push({
    id: '00000000-0000-4000-8000-000000000012',
    name: 'ฝน',
    role: 'cashier',
    pin: '7316',
  });
  api.taxProfile.taxId = '1234567890121';
  await tab('เริ่มต้น').click();
  await row('พร้อมเพย์').getByText('ตั้งแล้ว').waitFor();
  await row('เลขผู้เสียภาษี').getByText('ใส่แล้ว').waitFor();
  await row('พนักงาน').getByText('2 คน').waitFor();
  expect(await button('ตั้งค่าพร้อมเพย์').count()).toBe(0);
  await openOnTill();
  await heading('พร้อมขายแล้ว').waitFor();
  await page.getByText('เปิดแอปที่เครื่องขายแล้วใส่ PIN').waitFor();
});

it('หายไปเองเมื่อเซิร์ฟเวอร์ได้บิลแรก และร้านที่ขายแล้วไม่เห็น', async () => {
  await openAsOwner();
  await tab('เริ่มต้น').waitFor();
  api.hasSold = true;
  await tab('พนักงาน').click();
  await tab('เริ่มต้น').waitFor({ state: 'detached' });
  await heading('พนักงาน').waitFor();

  await page.goto(web.origin);
  await heading('เครื่องขาย').waitFor();
  expect(await tab('เริ่มต้น').count()).toBe(0);
});

it('ถามสถานะไม่สำเร็จก็ยังใช้หน้าอื่นได้ และลองใหม่ในหน้าเริ่มต้นได้', async () => {
  const failed = { status: 500, json: { code: 'internal', message: 'ระบบขัดข้อง' } };
  api.overrides.set('GET /v1/shop/setup', failed);
  await openAsOwner();
  await heading('เครื่องขาย').waitFor();
  api.overrides.clear();
  await tab('พนักงาน').click();
  await tab('เริ่มต้น').waitFor();
  api.overrides.set('GET /v1/shop/setup', failed);
  await tab('เริ่มต้น').click();
  await alert().waitFor();
  api.overrides.clear();
  await button('ลองใหม่').click();
  await heading('เพิ่มสินค้าก่อนเริ่มขาย').waitFor();
});

it('แท็บร้านเปลี่ยนประเภทและเลขคิวได้ แตะสวิตช์แล้วค่าคงอยู่แม้เปลี่ยนประเภท', async () => {
  await openAsOwner();
  await tab('ร้าน').click();
  const queue = page.getByRole('switch', { name: 'ใช้เลขคิว' });
  const isOn = (value: boolean) =>
    page.getByRole('switch', { name: 'ใช้เลขคิว', checked: value }).waitFor();
  await isOn(true);
  let answer = () => {};
  api.slowReply = {
    to: 'PATCH /v1/shop/settings',
    until: new Promise((resolve) => {
      answer = resolve;
    }),
  };
  await button(/^ร้านแบบอื่น/).click();
  // ระหว่างบันทึกแตะต่อไม่ได้
  await expect.poll(() => button(/^ค้าปลีก/).isDisabled()).toBe(true);
  answer();
  api.slowReply = null;
  await isOn(false);
  // ยังไม่เคยตั้งเลขคิว จึงเปลี่ยนตามประเภทร้าน
  await button(/^ค้าปลีก/).click();
  await isOn(false);
  expect([api.businessType, api.usesQueue]).toEqual(['retail', null]);
  await queue.click();
  await isOn(true);
  await button(/^บริการ/).click();
  await expect.poll(() => api.businessType).toBe('service');
  await isOn(true);
  expect(api.usesQueue).toBe(true);
});
