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
  context = await web.browser.newContext({ viewport: { width: 412, height: 915 } });
  context.setDefaultTimeout(10_000);
  await api.attach(context);
  page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error));
  api.signInAs('otp');
});
afterEach(async () => {
  await context.close();
  expect(pageErrors).toEqual([]);
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const field = () => page.getByLabel('ชื่อ-นามสกุลตามบัตรประชาชน', { exact: true });
const text = (value: string) => page.getByText(value).first();
async function openCard() {
  await page.goto(web.origin);
  await button('ร้าน').click();
}

it('ร้านเดิมที่ยังไม่มีชื่อใส่ชื่อได้ และต้องมีทั้งชื่อและนามสกุล', async () => {
  api.idCardName = null;
  await openCard();
  await text('ยังไม่ได้บันทึก').waitFor();
  await button('ใส่ชื่อตามบัตรประชาชน').click();
  await field().fill('นาย สมมติ');
  await button('บันทึกชื่อตามบัตร').click();
  await text('ใส่ทั้งชื่อและนามสกุล เว้นวรรคตรงกลาง').waitFor();
  expect(api.idCardName).toBeNull();
  await field().fill('นายสมมติ ตัวอย่าง');
  await button('บันทึกชื่อตามบัตร').click();
  await page.getByText('นายสมมติ ตัวอย่าง', { exact: true }).waitFor();
  expect(api.idCardName).toBe('นายสมมติ ตัวอย่าง');
});

it.each([360, 600, 1280])('จอ %i px ไม่ล้นทั้งตัวหนังสือปกติและใหญ่', async (width) => {
  await page.setViewportSize({ width, height: 800 });
  await openCard();
  for (const step of ['1-card', '2-edit']) {
    for (const size of ['normal', 'large']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.textSize = value;
      }, size);
      await page.evaluate(() => document.fonts.ready);
      await button(step === '1-card' ? 'แก้ชื่อตามบัตรประชาชน' : 'ไม่แก้ชื่อ').scrollIntoViewIfNeeded();
      await expectAccessible(page);
      await page.screenshot({ path: `test-results/ui/id-card-name-${width}-${size}-${step}.png` });
    }
    if (step === '1-card') await button('แก้ชื่อตามบัตรประชาชน').click();
  }
});
