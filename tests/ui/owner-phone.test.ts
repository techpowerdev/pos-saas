import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeApi, smsCode } from './fake-api.ts';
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
    viewport: { width: 412, height: 915 },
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
const field = (label: string) => page.getByLabel(label, { exact: true });
const text = (value: string | RegExp) => page.getByText(value).first();
const changeButton = () => button('เปลี่ยนเบอร์ที่ใช้เข้าร้าน');
const ownPhone = '0812345678';
const newPhone = '0898765432';
const changePath = 'POST /v1/owner-phone/change';

async function openCard() {
  await page.goto(web.origin);
  await button('ร้าน').click();
  await page.getByRole('heading', { name: 'เบอร์ที่ใช้เข้าร้าน' }).waitFor();
}
async function fillNewPhone() {
  await button('ส่งรหัสไปเบอร์เดิม').click();
  await field('รหัสจาก SMS ที่เบอร์เดิม').fill(smsCode);
  await field('เบอร์ใหม่').fill(newPhone);
  await button('ส่งรหัสไปเบอร์ใหม่').click();
  await field('รหัสจาก SMS ที่เบอร์ใหม่').fill(smsCode);
}
async function signInWith(phone: string) {
  await page.goto(web.origin);
  await field('เบอร์โทร').fill(phone);
  await button('ส่งรหัสทาง SMS').click();
  await field('รหัสจาก SMS').fill(smsCode);
  await button('ไปต่อ').click();
}

it('เปลี่ยนเบอร์จนเสร็จ แล้วเห็นว่าเปลี่ยนได้อีกเมื่อไร', async () => {
  api.signInAs('otp');
  await openCard();
  await text('ลงท้าย 5678').waitFor();
  await changeButton().click();
  await text('ซิมเดิมหาย?').waitFor();
  await button('ส่งรหัสไปเบอร์เดิม').click();
  await field('รหัสจาก SMS ที่เบอร์เดิม').fill('000000');
  await field('เบอร์ใหม่').fill('02123');
  await button('ส่งรหัสไปเบอร์ใหม่').click();
  await text('ใส่เบอร์มือถือ 10 หลัก').waitFor();
  expect(api.calls).not.toContain('POST /v1/owner-phone/new-code');
  await field('เบอร์ใหม่').fill('089 876 5432');
  await button('ส่งรหัสไปเบอร์ใหม่').click();
  await page.getByRole('alert').getByText('รหัสไม่ถูกต้อง').waitFor();
  await field('รหัสจาก SMS ที่เบอร์เดิม').fill(smsCode);
  await button('ส่งรหัสไปเบอร์ใหม่').click();

  await text('เก็บซิมเดิมไว้ 7 วัน').waitFor();
  expect(await field('รหัสจาก SMS ที่เบอร์ใหม่').inputValue()).toBe('');
  expect(await button('เปลี่ยนเบอร์').isDisabled()).toBe(true);
  await field('รหัสจาก SMS ที่เบอร์ใหม่').fill(smsCode);
  await button('เปลี่ยนเบอร์').click();
  await page.getByRole('heading', { name: 'เปลี่ยนเบอร์แล้ว' }).waitFor();
  await text('พร้อมเพย์เบอร์เดิม').waitFor();
  expect(api.phone).toBe('+66898765432');
  await button('เสร็จแล้ว').click();
  await text('ลงท้าย 5432').waitFor();
  await text(/^เปลี่ยนได้อีกครั้งหลัง/).waitFor();
  expect(await changeButton().count()).toBe(0);
});

it('คำตอบหายหลังเปลี่ยนแล้ว บอกว่าเปลี่ยนสำเร็จ', async () => {
  api.signInAs('otp');
  await openCard();
  await changeButton().click();
  await fillNewPhone();
  api.loseReplyTo = changePath;
  await button('เปลี่ยนเบอร์').click();
  await page.getByRole('heading', { name: 'เปลี่ยนเบอร์แล้ว' }).waitFor();
  expect(api.calls.filter((call) => call === changePath)).toHaveLength(1);
});

it('เบอร์ใหม่ใช้กับร้านอื่น บอกแล้วเริ่มใหม่ได้ ส่วนเบอร์เดิมไม่เปลี่ยน', async () => {
  api.signInAs('otp');
  await openCard();
  await changeButton().click();
  await fillNewPhone();
  api.overrides.set(changePath, {
    status: 409,
    json: { code: 'phone_taken', message: 'เบอร์นี้ใช้กับร้านอื่นอยู่ กรุณาใช้เบอร์อื่น' },
  });
  await button('เปลี่ยนเบอร์').click();
  await page.getByRole('alert').getByText('ใช้กับร้านอื่นอยู่').waitFor();
  await button('แก้เบอร์ใหม่ หรือส่งรหัสใหม่').click();
  expect(await field('เบอร์ใหม่').inputValue()).toBe(newPhone);
  expect(await field('รหัสจาก SMS ที่เบอร์เดิม').inputValue()).toBe(smsCode);
  expect(await page.getByRole('alert').count()).toBe(0);
  await button('ไม่เปลี่ยน').click();
  await changeButton().waitFor();
  await text('ลงท้าย 5678').waitFor();
});

it('ส่ง SMS ไม่สำเร็จ บอกแล้วกดส่งใหม่ได้', async () => {
  api.signInAs('otp');
  await openCard();
  await changeButton().click();
  api.overrides.set('POST /v1/owner-phone/current-code', {
    status: 502,
    json: { code: 'sms_failed', message: 'ส่ง SMS ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง' },
  });
  await button('ส่งรหัสไปเบอร์เดิม').click();
  await page.getByRole('alert').getByText('ส่ง SMS ไม่สำเร็จ').waitFor();
  api.overrides.clear();
  await button('ส่งรหัสไปเบอร์เดิม').click();
  await field('เบอร์ใหม่').waitFor();
});

it('เข้าใช้ด้วยเบอร์เดิม เอาเบอร์กลับ ตั้ง PIN ใหม่ แล้วไปตรวจเครื่องขาย', async () => {
  api.changePhone('+66898765432');
  await signInWith(ownPhone);
  await page.getByRole('heading', { name: 'เบอร์นี้ถูกเปลี่ยนแล้ว' }).waitFor();
  await text(/ลงท้าย 5432/).waitFor();
  await page.getByRole('heading', { name: 'เอาเบอร์กลับมาใช้' }).waitFor();
  expect(await button('จับคู่เครื่องนี้กับร้าน').count()).toBe(0);
  expect(api.me.owner).toBeNull();
  await button('เอาเบอร์นี้กลับมา').click();
  await text('ได้เบอร์กลับมาแล้ว').waitFor();
  await field('PIN ใหม่ 6 หลัก').fill('739201');
  await field('ใส่ PIN ใหม่อีกครั้ง').fill('739201');
  await button('ตั้ง PIN ใหม่').click();
  await button('เครื่องขาย').and(page.locator('[aria-current=page]')).waitFor();
  expect(api.phone).toBe('+66812345678');
  expect(api.staff[0]?.pin).toBe('739201');
});

it('เบอร์เดิมที่เจ้าของเปลี่ยนเอง กลับไปเข้าใช้ด้วยเบอร์ใหม่ได้', async () => {
  api.changePhone('+66898765432');
  await signInWith(ownPhone);
  await button('เข้าใช้ด้วยเบอร์อื่น').click();
  expect(await field('เบอร์โทร').inputValue()).toBe('');
  await button('จับคู่เครื่องนี้กับร้าน').waitFor();
  expect(api.phone).toBe('+66898765432');
});

describe.each([360, 600, 1280])('จอ %i px', (width) => {
  it.each(['normal', 'large'] as const)('ตัวหนังสือ %s ไม่ล้นทุกขั้น', async (size) => {
    const check = async (name: string) => {
      await page.evaluate((value) => {
        document.documentElement.dataset.textSize = value;
      }, size);
      await page.evaluate(() => document.fonts.ready);
      await expectAccessible(page);
      await page.screenshot({ path: `test-results/ui/owner-phone-${width}-${size}-${name}.png` });
    };
    await page.setViewportSize({ width, height: 800 });
    api.signInAs('otp');
    await openCard();
    await changeButton().scrollIntoViewIfNeeded();
    await check('1-card');
    await changeButton().click();
    await check('2-current');
    await button('ส่งรหัสไปเบอร์เดิม').click();
    await field('เบอร์ใหม่').waitFor();
    await check('3-new');
    await field('รหัสจาก SMS ที่เบอร์เดิม').fill(smsCode);
    await field('เบอร์ใหม่').fill(newPhone);
    await button('ส่งรหัสไปเบอร์ใหม่').click();
    await field('รหัสจาก SMS ที่เบอร์ใหม่').fill(smsCode);
    await check('4-confirm');
    await button('เปลี่ยนเบอร์').click();
    await button('เสร็จแล้ว').waitFor();
    await check('5-done');
    await button('เสร็จแล้ว').click();
    await text(/^เปลี่ยนได้อีกครั้งหลัง/).scrollIntoViewIfNeeded();
    await check('6-waiting');

    api.me.owner = null;
    await signInWith(ownPhone);
    await button('เอาเบอร์นี้กลับมา').waitFor();
    await check('7-restore');
    await button('เอาเบอร์นี้กลับมา').click();
    await field('PIN ใหม่ 6 หลัก').waitFor();
    await check('8-pin');
  });
});
