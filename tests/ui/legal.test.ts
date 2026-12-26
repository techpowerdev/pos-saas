import { addDays } from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeApi, smsCode } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';

let web: Awaited<ReturnType<typeof startWeb>>;
let context: BrowserContext;
let page: Page;
let api: FakeApi;
const pageErrors: Error[] = [];

/** ข้อความสมมติ มีทุกรูปแบบที่รองรับ และข้อความที่พยายามสั่งรันสคริปต์ */
const TEXTS = {
  terms: `# ข้อตกลงสมมติ

## 1. หัวข้อสมมติ

ข้อความ**ตัวหนา**ที่ใช้ทดสอบ

- รายการแรก
- รายการที่สอง

| เรื่อง | ระยะเวลา |
|---|---|
| ข้อมูลสมมติ | 1 ปี |
| ${'ก'.repeat(80)} | 2 ปี |

<img src=x onerror="globalThis.wasHacked = true">
[กดที่นี่](javascript:globalThis.wasHacked=true)`,
  dataProcessing: 'การประมวลผลสมมติ',
  privacy: 'นโยบายสมมติ',
};
const ACCEPT = /^ฉันเป็นเจ้าของหรือมีอำนาจทำแทนร้าน/;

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
const heading = (name: string) => page.getByRole('heading', { name, exact: true });
const checkbox = () => page.getByRole('checkbox', { name: ACCEPT });
const dialog = () => page.getByRole('dialog');
const calls = (path: string) => api.calls.filter((call) => call === path).length;

/** ชุดทดสอบแตะเร็วกว่าคน การแตะที่เดิมทันทีหลังจอเปลี่ยนจึงถูกนับเป็นการแตะซ้ำ */
const pauseTaps = () => page.waitForTimeout(500);

async function read(name: string, text: string) {
  await button(name).click();
  await dialog().getByText(text).waitFor();
  await dialog().getByRole('button', { name: 'กลับ' }).click();
  await dialog().waitFor({ state: 'detached' });
  await pauseTaps();
}
async function announce(edition: number) {
  await pauseTaps();
  await button(`ประกาศฉบับที่ ${edition}`).click();
}
/** กรอกถึงขั้นสุดท้าย เหลือแค่ข้อตกลง */
async function fillUntilLast() {
  api.signInAs('otp', false);
  await page.goto(web.origin);
  await field('ชื่อร้าน').fill('ร้านสมมติ');
  await button('ไปต่อ').click();
  await button('ไปต่อ').click();
  await field('ชื่อที่แสดงบนเครื่องขาย').fill('เจ้าของสมมติ');
  await field('ชื่อ-นามสกุลตามบัตรประชาชน').fill('สมมติ ตัวอย่าง');
  await field('PIN ใหม่ 6 หลัก').fill('482915');
  await field('ใส่ PIN ใหม่อีกครั้ง').fill('482915');
}
async function openOperator() {
  api.membership.isOperator = true;
  api.signInAs('otp');
  await page.goto(web.origin);
  await button('ข้อตกลงและนโยบาย').click();
  await heading('ข้อตกลงและนโยบาย').waitFor();
}
async function fillEdition(texts: typeof TEXTS, effectiveOn: string) {
  await field('ข้อตกลงการใช้งาน').fill(texts.terms);
  await field('ข้อตกลงประมวลผลข้อมูล').fill(texts.dataProcessing);
  await field('นโยบายความเป็นส่วนตัว').fill(texts.privacy);
  await field('วันเริ่มใช้').fill(effectiveOn);
}

const SCREENS = [360, 600, 1280].flatMap((width) =>
  (['normal', 'large'] as const).map((size) => ({ width, size })),
);
describe.each(SCREENS)('จอ $width px ตัวหนังสือ $size', ({ width, size }) => {
  let shots = 0;
  beforeEach(async () => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
  });
  async function look(name: string) {
    await page.evaluate((text) => {
      document.documentElement.dataset.textSize = text;
      return document.fonts.ready;
    }, size);
    await expectAccessible(page);
    const order = String(++shots).padStart(2, '0');
    await page.screenshot({
      path: `test-results/ui/legal-${width}-${size}-${order}-${name}.png`,
      fullPage: true,
    });
  }

  it('อ่านก่อนส่งเบอร์ ยอมรับแล้วสมัคร และเปิดดูฉบับที่ยอมรับได้', async () => {
    api.legal.publish(TEXTS);
    await page.goto(web.origin);
    await button('นโยบายความเป็นส่วนตัว').waitFor();
    await look('phone');
    await field('เบอร์โทร').fill('0812345678');
    await read('นโยบายความเป็นส่วนตัว', TEXTS.privacy);
    expect(await field('เบอร์โทร').inputValue()).toBe('0812345678');

    await fillUntilLast();
    await button('สร้างร้าน').click();
    await page.getByText('ติ๊กช่องนี้เพื่อยอมรับก่อนสร้างร้าน').waitFor();
    expect(calls('POST /v1/shops')).toBe(0);
    await look('not-accepted');
    await button('ข้อตกลงการใช้งาน').click();
    await dialog().getByRole('heading', { name: '1. หัวข้อสมมติ' }).waitFor();
    await dialog().getByText('<img src=x').waitFor();
    expect(await dialog().locator('img, a').count()).toBe(0);
    expect(await page.evaluate(() => 'wasHacked' in globalThis)).toBe(false);
    await look('reading');
    await dialog().getByRole('button', { name: 'กลับ' }).click();
    await read('ข้อตกลงประมวลผลข้อมูล', TEXTS.dataProcessing);
    await read('นโยบายความเป็นส่วนตัว', TEXTS.privacy);
    expect(await field('ชื่อที่แสดงบนเครื่องขาย').inputValue()).toBe('เจ้าของสมมติ');
    expect(await field('PIN ใหม่ 6 หลัก').inputValue()).toBe('482915');
    await checkbox().check();
    await look('accepted');
    await button('สร้างร้าน').click();
    await button('สร้างร้าน').waitFor({ state: 'detached' });
    expect(api.legal.accepted).toMatchObject({ edition: 1, ...TEXTS });

    api.legal.publish({ ...TEXTS, terms: 'ข้อตกลงใหม่กว่า' });
    await page.goto(web.origin);
    await button('ร้าน').click();
    await heading('ข้อตกลงที่ยอมรับ').waitFor();
    await page.getByText(/^ฉบับที่ 1 ยอมรับเมื่อ/).waitFor();
    await look('shop');
    await read('ข้อตกลงการใช้งาน', 'ข้อความตัวหนาที่ใช้ทดสอบ');
  });

  it('ทีมงานตรวจตัวอย่างแล้วประกาศฉบับแรกและฉบับที่ตั้งวันล่วงหน้า', async () => {
    const { legal } = api;
    await openOperator();
    await page.getByText(/^ยังไม่ประกาศฉบับแรก/).waitFor();
    await button('ประกาศฉบับใหม่').click();
    await heading('ประกาศฉบับที่ 1').waitFor();
    await fillEdition({ ...TEXTS, privacy: 'ติดต่อ 【อีเมล】' }, addDays(legal.today, -1));
    await button('ไปต่อ').click();
    await page.getByText('ยังมีช่อง 【 】').waitFor();
    await page.getByText('เลือกวันนี้หรือหลังจากนี้').waitFor();
    await look('form');
    await fillEdition(TEXTS, legal.today);
    await button('ไปต่อ').click();
    await heading('ตรวจก่อนประกาศ').waitFor();
    await page.getByText(/ประกาศแล้วแก้หรือลบไม่ได้/).waitFor();
    await read('ข้อตกลงการใช้งาน', 'ข้อความตัวหนาที่ใช้ทดสอบ');
    await look('preview');
    expect(legal.editions).toEqual([]);
    await announce(1);
    await page.getByText('ฉบับที่ 1 (ใช้อยู่)').waitFor();

    await button('ประกาศฉบับใหม่').click();
    await heading('ประกาศฉบับที่ 2').waitFor();
    expect(await field('นโยบายความเป็นส่วนตัว').inputValue()).toBe(TEXTS.privacy);
    await fillEdition({ ...TEXTS, terms: 'ข้อตกลงใหม่' }, addDays(legal.today, 30));
    await button('ไปต่อ').click();
    await page.getByText(/^แอปยังไม่แจ้งร้านเดิม/).waitFor();
    await look('preview-next');
    await announce(2);
    await page.getByText('ฉบับที่ 2 (รอเริ่มใช้)').waitFor();
    await look('list');
    expect(legal.editions).toMatchObject([
      { edition: 1, effectiveOn: legal.today, ...TEXTS },
      { edition: 2, effectiveOn: addDays(legal.today, 30), terms: 'ข้อตกลงใหม่' },
    ]);
  });

  it('ยังไม่เปิดรับสมัคร', async () => {
    api.legal.signupNeedsLegal = true;
    api.signInAs('otp', false);
    await page.goto(web.origin);
    await heading('ยังไม่เปิดรับสมัคร').waitFor();
    await look('closed');
    api.legal.publish(TEXTS);
    await button('ลองใหม่').click();
    await heading('ร้านของคุณ').waitFor();
  });
});

it('ฉบับเปลี่ยนระหว่างกรอก ต้องอ่านและติ๊กใหม่ โดยข้อมูลอื่นไม่หาย', async () => {
  api.legal.publish(TEXTS);
  await fillUntilLast();
  await checkbox().check();
  api.legal.publish({ ...TEXTS, terms: 'ข้อตกลงใหม่' });
  await button('สร้างร้าน').click();
  await page.getByRole('alert').getByText('ข้อตกลงเพิ่งเปลี่ยน').waitFor();
  await checkbox().waitFor();
  expect(await checkbox().isChecked()).toBe(false);
  expect(await field('PIN ใหม่ 6 หลัก').inputValue()).toBe('482915');
  expect(api.legal.accepted).toBeNull();
  await read('ข้อตกลงการใช้งาน', 'ข้อตกลงใหม่');
  await checkbox().check();
  await button('สร้างร้าน').click();
  await button('สร้างร้าน').waitFor({ state: 'detached' });
  expect(api.legal.accepted?.edition).toBe(2);
});

it('โหลดข้อตกลงไม่ได้ สร้างร้านไม่ได้จนกว่าจะโหลดสำเร็จ', async () => {
  api.legal.publish(TEXTS);
  const failure = { status: 503, json: { code: 'internal', message: 'ระบบขัดข้อง' } };
  api.overrides.set('GET /v1/legal', failure);
  await fillUntilLast();
  await page.getByText(/^โหลดข้อตกลงไม่ได้/).waitFor();
  expect(await button('สร้างร้าน').getAttribute('aria-disabled')).toBe('true');
  expect(await checkbox().count()).toBe(0);
  api.overrides.delete('GET /v1/legal');
  await button('โหลดข้อตกลงอีกครั้ง').click();
  await checkbox().check();
  await button('สร้างร้าน').click();
  await button('สร้างร้าน').waitFor({ state: 'detached' });
  expect(api.legal.accepted?.edition).toBe(1);
});

it('มีคนประกาศไปก่อน ข้อความที่พิมพ์ไม่หาย และต้องตรวจใหม่', async () => {
  await openOperator();
  await button('ประกาศฉบับใหม่').click();
  await fillEdition({ ...TEXTS, terms: 'ของฉัน' }, api.legal.today);
  await button('ไปต่อ').click();
  api.legal.publish(TEXTS);
  await announce(1);
  await heading('ประกาศฉบับที่ 2').waitFor();
  await page.getByRole('alert').getByText('มีฉบับใหม่กว่าที่เห็นอยู่').waitFor();
  expect(await field('ข้อตกลงการใช้งาน').inputValue()).toBe('ของฉัน');
  expect(api.legal.editions).toHaveLength(1);
});

it('ตั้งวันเริ่มใช้ผิดแล้วประกาศฉบับใหม่แทนได้ และปี พ.ศ. ในช่องวันที่ไม่ผ่าน', async () => {
  const { legal } = api;
  legal.publish(TEXTS, addDays(legal.today, 300));
  await openOperator();
  await page.getByText('ฉบับที่ 1 (รอเริ่มใช้)').waitFor();
  await button('ประกาศฉบับใหม่').click();
  await field('วันเริ่มใช้').fill(legal.today.replace(/^\d+/, (year) => String(Number(year) + 543)));
  await button('ไปต่อ').click();
  await page.getByText('ตั้งล่วงหน้าได้ไม่เกิน 1 ปี และช่องนี้ใช้ปี ค.ศ.').waitFor();
  await field('วันเริ่มใช้').fill(legal.today);
  await button('ไปต่อ').click();
  await page.getByText('ใช้แทนฉบับที่ 1 ที่รอเริ่มใช้').waitFor();
  expect(await page.getByText(/^แอปยังไม่แจ้งร้านเดิม/).count()).toBe(0);
  await announce(2);
  await page.getByText('ฉบับที่ 2 (ใช้อยู่)').waitFor();
  await page.getByText('ฉบับที่ 1 (ถูกแทนแล้ว)').waitFor();
});

it('สิทธิ์ทีมงานหมดเวลา ยืนยัน SMS แล้วประกาศต่อให้', async () => {
  await openOperator();
  await button('ประกาศฉบับใหม่').click();
  await fillEdition(TEXTS, api.legal.today);
  await button('ไปต่อ').click();
  const path = 'POST /v1/operator/legal-editions';
  api.overrides.set(path, { status: 403, json: { code: 'otp_required', message: 'ยืนยันอีกครั้ง' } });
  await announce(1);
  await dialog().getByLabel('เบอร์โทร').fill('0812345678');
  api.overrides.delete(path);
  await button('ส่งรหัสทาง SMS').click();
  await field('รหัสจาก SMS').fill(smsCode);
  await dialog().getByRole('button', { name: 'ไปต่อ' }).click();
  await page.getByText('ฉบับที่ 1 (ใช้อยู่)').waitFor();
  expect(api.legal.editions).toHaveLength(1);
});
