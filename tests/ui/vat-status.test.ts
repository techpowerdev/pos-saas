import type { PushedOperation } from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeApi, pairingCode, smsCode } from './fake-api.ts';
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

const button = (name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const field = (label: string) => page.getByLabel(label, { exact: true });
const dialog = () => page.getByRole('dialog');
const pause = () => page.waitForTimeout(550);
const seller = { legalName: 'บริษัท สมมติ จำกัด', taxId: '1234567890121', address: '1 ถนนสมมติ' };
const dateText = (date: string) =>
  new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(date));

async function openShopTab() {
  api.signInAs('otp');
  await page.goto(web.origin);
  await button('ร้าน').click();
  await page.getByRole('heading', { name: 'สถานะ VAT' }).waitFor();
}
async function fillSeller() {
  await field('ชื่อผู้เสียภาษี').fill(seller.legalName);
  await dialog().getByLabel('เลขประจำตัวผู้เสียภาษี 13 หลัก').fill(seller.taxId);
  await field('ที่อยู่ตามใบทะเบียน').fill(seller.address);
}
/** หน้าสรุปขึ้นแทนที่ปุ่มเดิม ต้องหยุดแตะก่อนจึงบันทึกได้ */
async function confirmChange() {
  await button('ไปต่อ').click();
  await button('กลับไปแก้').waitFor();
  await pause();
  await dialog().getByRole('button', { name: 'บันทึก' }).click();
}

it('ตั้งวันเริ่มจด แก้วัน แล้วยกเลิก', async () => {
  await openShopTab();
  await page.getByText('ยังไม่จด VAT', { exact: true }).waitFor();
  await button('ตั้งวันเริ่มจด VAT').click();
  expect(await field('วันเริ่มจด VAT').inputValue()).toBe(api.day(1));

  for (const [date, message] of [
    ['', 'เลือกวันที่'],
    [api.day(0), `เลือกวันที่ ${dateText(api.day(1))}`],
    [api.day(366), `เลือกวันที่ ${dateText(api.day(1))}`],
  ] as const) {
    await field('วันเริ่มจด VAT').fill(date);
    await button('ไปต่อ').click();
    await dialog().getByText(message).waitFor();
  }
  for (const message of ['กรุณาใส่ชื่อผู้เสียภาษี', 'เลขประจำตัวผู้เสียภาษีไม่ถูกต้อง', 'กรุณาใส่ที่อยู่']) {
    await dialog().getByText(message).waitFor();
  }
  await field('วันเริ่มจด VAT').fill(api.day(10));
  await fillSeller();
  await button('ไปต่อ').click();
  await page.getByText('แอปยังออกใบกำกับภาษีไม่ได้').waitFor();
  await button('กลับไปแก้').click();
  expect(await field('ชื่อผู้เสียภาษี').inputValue()).toBe(seller.legalName);
  expect(api.calls).not.toContain('PUT /v1/shop/vat-change');
  await confirmChange();
  await page.getByText(`เริ่มจด VAT วันที่ ${dateText(api.day(10))}`).waitFor();
  expect(api.taxProfile).toMatchObject({
    vatRegistered: false,
    scheduled: { effectiveFrom: api.day(10), vatRegistered: true, ...seller },
  });

  // บันทึกแล้วแต่คำตอบหาย ปิดหน้าต่างต้องเห็นวันที่เซิร์ฟเวอร์ใช้จริง
  await button('แก้วันหรือข้อมูล VAT').click();
  expect(await field('ที่อยู่ตามใบทะเบียน').inputValue()).toBe(seller.address);
  await field('วันเริ่มจด VAT').fill(api.day(3));
  api.loseReplyTo = 'PUT /v1/shop/vat-change';
  await confirmChange();
  await page.getByRole('alert').waitFor();
  await button('ปิด').click();
  await page.getByText(`เริ่มจด VAT วันที่ ${dateText(api.day(3))}`).waitFor();

  await button('ยกเลิกที่ตั้งไว้').click();
  await pause();
  await dialog().getByRole('button', { name: 'ยกเลิกที่ตั้งไว้' }).click();
  await button('ตั้งวันเริ่มจด VAT').waitFor();
  expect(api.taxProfile.scheduled).toBeNull();
});

it('ร้านที่จด VAT ตั้งวันเลิกจดได้ และเจ้าของที่เข้าด้วย PIN ต้องยืนยันด้วย SMS', async () => {
  api.taxProfile = { vatRegistered: true, ...seller };
  await openShopTab();
  api.signInAs('pin');
  api.overrides.set('PUT /v1/shop/vat-change', {
    status: 403,
    json: { code: 'otp_required', message: 'ต้องยืนยัน' },
  });
  await page.getByText(seller.legalName).waitFor();
  await button('ตั้งวันเลิกจด VAT').click();
  await page.getByText('ไม่ใช่วันที่ยื่นขอ').waitFor();
  await field('วันเลิกจด VAT').fill(api.day(2));
  await confirmChange();
  await page.getByRole('heading', { name: 'ยืนยันว่าเป็นเจ้าของ' }).waitFor();
  api.overrides.clear();
  await field('เบอร์โทร').fill('0812345678');
  await button('ส่งรหัสทาง SMS').click();
  await field('รหัสจาก SMS').fill(smsCode);
  await button('ไปต่อ').click();
  await button('ยกเลิกที่ตั้งไว้').waitFor();
  await page.getByText(`เลิกจด VAT วันที่ ${dateText(api.day(2))}`).waitFor();
  expect(api.taxProfile.scheduled).toMatchObject({ vatRegistered: false, taxId: seller.taxId });
});

it('สถานะเปลี่ยนไปแล้วระหว่างกรอก บอกและแสดงสถานะล่าสุด', async () => {
  await openShopTab();
  await button('ตั้งวันเริ่มจด VAT').click();
  await fillSeller();
  api.taxProfile = { vatRegistered: true, ...seller };
  await confirmChange();
  await page.getByRole('alert').getByText('เปลี่ยนไปแล้ว').waitFor();
  await button('ปิด').click();
  await page.getByText('จด VAT แล้ว', { exact: true }).waitFor();
  expect(await page.getByRole('alert').count()).toBe(0);
});

it('แตะไปต่อซ้ำเร็ว ๆ ไม่บันทึก', async () => {
  await page.setViewportSize({ width: 412, height: 915 });
  api.taxProfile = { vatRegistered: true, ...seller };
  await openShopTab();
  await button('ตั้งวันเลิกจด VAT').click();
  // หน้าสรุปวางปุ่มไว้คนละที่ จึงเลื่อนปุ่มบันทึกมาไว้ใต้นิ้วทันทีที่ขึ้น
  const box = await button('ไปต่อ').boundingBox();
  if (!box) throw new Error('ไม่เห็นปุ่ม');
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.click(x, y);
  await button('กลับไปแก้').waitFor();
  await button('บันทึก').evaluate((element, top) => {
    const now = element.getBoundingClientRect();
    (element as HTMLElement).style.translate = `0 ${top - now.y}px`;
  }, box.y);
  await page.mouse.click(x, y, { clickCount: 2 });
  await page.waitForTimeout(200);
  expect(api.calls).not.toContain('PUT /v1/shop/vat-change');
  await pause();
  await page.mouse.click(x, y);
  await page.getByText('เลิกจด VAT วันที่').first().waitFor();
  expect(api.calls).toContain('PUT /v1/shop/vat-change');
});

describe('แก้ข้อมูลผู้เสียภาษีของร้านที่จด VAT', () => {
  const path = 'PATCH /v1/shop/vat-details';
  const save = () => dialog().getByRole('button', { name: 'บันทึก' }).click();
  beforeEach(async () => {
    api.taxProfile = { vatRegistered: true, ...seller };
    await openShopTab();
    await button('แก้ชื่อ เลข หรือที่อยู่').click();
  });

  it('เห็นค่าเดิมกับค่าใหม่และคำเตือนเฉพาะช่องที่เปลี่ยน แล้วส่งเฉพาะช่องนั้น', async () => {
    expect(await field('ชื่อผู้เสียภาษี').inputValue()).toBe(seller.legalName);
    await field('ชื่อผู้เสียภาษี').fill(' ');
    await dialog().getByLabel('เลขประจำตัวผู้เสียภาษี 13 หลัก').fill('1234567890122');
    await field('ที่อยู่ตามใบทะเบียน').fill('');
    await button('ไปต่อ').click();
    for (const message of ['กรุณาใส่ชื่อผู้เสียภาษี', 'เลขประจำตัวผู้เสียภาษีไม่ถูกต้อง', 'กรุณาใส่ที่อยู่']) {
      await dialog().getByText(message).waitFor();
    }
    await fillSeller();
    await field('ที่อยู่ตามใบทะเบียน').fill('2 ถนนใหม่');
    await button('ไปต่อ').click();
    await dialog().getByText('ถ้าย้ายร้าน').waitFor();
    const summary = await dialog().innerText();
    expect(summary).toContain(seller.address);
    expect(summary).toContain('2 ถนนใหม่');
    expect(summary).not.toContain(seller.taxId);
    expect(summary).not.toContain('พิมพ์ผิด');

    // อีกเครื่องแก้ชื่อระหว่างที่กรอก ต้องไม่ถูกทับ
    api.taxProfile.legalName = 'ชื่อจากอีกเครื่อง';
    await pause();
    api.loseReplyTo = path;
    await save();
    await page.getByRole('alert').waitFor();
    await save();
    await dialog().waitFor({ state: 'detached' });
    await page.getByText('2 ถนนใหม่').waitFor();
    await page.getByText('ชื่อจากอีกเครื่อง').waitFor();
    expect(api.taxProfile).toMatchObject({ taxId: seller.taxId, address: '2 ถนนใหม่' });
  });

  it('แก้เลขมีคำเตือน และเจ้าของที่เข้าด้วย PIN ต้องยืนยันด้วย SMS', async () => {
    api.signInAs('pin');
    await dialog().getByLabel('เลขประจำตัวผู้เสียภาษี 13 หลัก').fill('0 0000 00000 00 1');
    await button('ไปต่อ').click();
    await dialog().getByText('แก้เลขเฉพาะเมื่อพิมพ์ผิด').waitFor();
    await pause();
    await save();
    await page.getByRole('heading', { name: 'ยืนยันว่าเป็นเจ้าของ' }).waitFor();
    await field('เบอร์โทร').fill('0812345678');
    await button('ส่งรหัสทาง SMS').click();
    await field('รหัสจาก SMS').fill(smsCode);
    await button('ไปต่อ').last().click();
    await page.getByText('เลขผู้เสียภาษี 0000000000001').waitFor();
    expect(api.taxProfile).toEqual({ vatRegistered: true, ...seller, taxId: '0000000000001' });
  });

  it('ไม่ได้แก้อะไร ปิดโดยไม่ส่งคำขอ', async () => {
    await button('ไปต่อ').click();
    await dialog().waitFor({ state: 'detached' });
    expect(api.calls).not.toContain(path);
  });

  it('ร้านเลิกจดระหว่างที่กรอก บอกและแสดงสถานะล่าสุด', async () => {
    await field('ที่อยู่ตามใบทะเบียน').fill('2 ถนนใหม่');
    await button('ไปต่อ').click();
    api.taxProfile = { vatRegistered: false, taxId: seller.taxId };
    await pause();
    await save();
    await page.getByRole('alert').getByText('ไม่ได้จด VAT').waitFor();
    expect(await dialog().innerText()).toContain(seller.address);
    await button('ปิด').click();
    await page.getByText('ยังไม่จด VAT', { exact: true }).waitFor();
  });
});

it('บอกชื่อเครื่องที่ยังไม่ได้ต่อเน็ตหลังตั้งวัน', async () => {
  const device = (label: string, minutesAgo: number | null) => ({
    id: '00000000-0000-4000-8000-000000000077',
    label,
    enrolledAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt:
      minutesAgo === null ? null : new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    pendingOps: 0,
  });
  const register = (code: string, item: ReturnType<typeof device> | null) => ({
    ...{ id: `00000000-0000-4000-8000-0000000000${code}`, code, name: `จุด ${code}`, device: item },
    ...{ takesPayment: true, previousDevices: [] },
  });
  api.registers = [
    register('01', device('แท็บเล็ต', 60)),
    register('02', device('มือถือ', -1)),
    register('03', null),
  ];
  const savedAt = new Date(Date.now() - 60_000).toISOString();
  api.taxProfile = {
    ...{ vatRegistered: false, taxId: null },
    scheduled: { ...seller, vatRegistered: true, effectiveFrom: api.day(1), savedAt },
  };
  await openShopTab();
  const notice = page.getByText('เปิดแอปในเครื่องเหล่านี้');
  await notice.waitFor();
  const text = await notice.locator('..').innerText();
  expect(text).toContain('จุด 01 (แท็บเล็ต)');
  expect(text).not.toContain('มือถือ');
  expect(text).not.toContain('จุด 03');
});

describe.each([360, 600, 1280])('จอ %i px', (width) => {
  it.each(['normal', 'large'] as const)('ตัวหนังสือ %s ไม่ล้น แม้ข้อมูลยาวเต็มที่', async (size) => {
    const long = { ...seller, legalName: 'ก'.repeat(200), address: 'ข'.repeat(500) };
    let shots = 0;
    const check = async () => {
      await page.evaluate((value) => {
        document.documentElement.dataset.textSize = value;
      }, size);
      await page.evaluate(() => document.fonts.ready);
      await expectAccessible(page);
      shots += 1;
      await page.screenshot({ path: `test-results/ui/vat-status-${width}-${size}-${shots}.png` });
    };
    await page.setViewportSize({ width, height: 800 });
    await openShopTab();
    await button('ตั้งวันเริ่มจด VAT').scrollIntoViewIfNeeded();
    await check();
    await button('ตั้งวันเริ่มจด VAT').click();
    await button('ไปต่อ').click();
    await check();
    await fillSeller();
    await button('ไปต่อ').click();
    await check();
    await pause();
    await dialog().getByRole('button', { name: 'บันทึก' }).click();
    await button('ยกเลิกที่ตั้งไว้').scrollIntoViewIfNeeded();
    await check();

    const savedAt = new Date().toISOString();
    api.taxProfile = {
      ...{ vatRegistered: false, taxId: null },
      scheduled: { ...long, vatRegistered: true, effectiveFrom: api.day(1), savedAt },
    };
    await openShopTab();
    await button('ยกเลิกที่ตั้งไว้').waitFor();
    await check();
    api.taxProfile = { vatRegistered: true, ...long };
    await openShopTab();
    await button('ตั้งวันเลิกจด VAT').click();
    await check();
    await button('ปิด').click();
    await button('แก้ชื่อ เลข หรือที่อยู่').scrollIntoViewIfNeeded();
    await check();
    await button('แก้ชื่อ เลข หรือที่อยู่').click();
    await check();
    await field('ชื่อผู้เสียภาษี').fill('ค'.repeat(200));
    await dialog().getByLabel('เลขประจำตัวผู้เสียภาษี 13 หลัก').fill('0000000000001');
    await field('ที่อยู่ตามใบทะเบียน').fill('ง'.repeat(500));
    await button('ไปต่อ').click();
    await button('กลับไปแก้').waitFor();
    await check();
  });
});

it('ตั้งวันแล้วเครื่องไม่มีเน็ต บิลข้ามเที่ยงคืนคิด VAT เอง ยอดที่จ่ายไม่เปลี่ยน', async () => {
  const midnight = Date.parse(`${api.day(1)}T00:00:00+07:00`);
  const beforeMs = midnight - 10 * 60_000;
  await page.clock.install({ time: beforeMs });
  api.clockAheadMs = beforeMs - Date.now();
  api.staff.push({
    id: '00000000-0000-4000-8000-000000000012',
    name: 'ฝน',
    role: 'cashier',
    pin: '7316',
  });
  await page.goto(web.origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await field('รหัสจับคู่ 8 หลัก').fill(pairingCode);
  await button('จับคู่เครื่อง').click();
  await page.getByRole('heading', { name: 'ใครกำลังขาย' }).waitFor();
  const inPage = (code: string) =>
    page.evaluate(`(async () => {
      const { deviceStore } = await import('/src/account/device-store.ts');
      const { shopData, skipOpenShift } = await import('/src/sale-test-data.ts');
      const { testId } = await import('/src/storage-test-data.ts');
      const sync = await import('/src/sync/index.ts');
      ${code}
    })()`);
  api.shopData = (await inPage(`
    await skipOpenShift(await deviceStore.database());
    return shopData('no-vat', testId(1, 1), 0);`)) as FakeApi['shopData'];
  api.scheduleVat({
    effectiveFrom: new Date(midnight + 7 * 3_600_000).toISOString().slice(0, 10),
    vat: { registered: true, ...seller },
  });
  await inPage('await sync.syncNow();');
  api.online = false;

  const logIn = async () => {
    await button(/^ฝน/).click();
    for (const digit of '7316') await button(digit).click();
  };
  const pay = async () => {
    await button(/^รับเงิน/).click();
    await pause();
    await button('พอดี').click();
    await button('ปิดบิล').click();
    await page.getByRole('region', { name: 'ปิดบิลแล้ว' }).waitFor();
    await pause();
  };
  await logIn();
  await button(/โซดา/).first().click();
  await pause();
  await pay();
  await button('ขายบิลต่อไป').click();
  // บิลที่สองเปิดก่อนเที่ยงคืน แล้วรับเงินหลังเที่ยงคืน
  await button(/โซดา/).first().click();
  await pause();
  await page.clock.fastForward(20 * 60_000);
  const who = button(/^ฝน/);
  const payButton = button(/^รับเงิน/);
  await who.or(payButton).first().waitFor();
  if (await who.count()) await logIn();
  await pay();

  const operations = (await inPage(`
    const database = await deviceStore.database();
    return (await database.operations.toArray()).filter(({ type }) => type === 'order.create');`)) as Pick<
    PushedOperation,
    'payload'
  >[];
  const orders = operations.map(({ payload }) => payload) as {
    vatRateBp: number | null;
    totalSatang: number;
    document: { taxProfileId: string };
  }[];
  expect(orders.map(({ vatRateBp }) => vatRateBp)).toEqual([null, 700]);
  expect(orders[1]?.totalSatang).toBe(orders[0]?.totalSatang);
  expect(orders[1]?.document.taxProfileId).not.toBe(orders[0]?.document.taxProfileId);
  await button('ดูใบเสร็จ').click();
  const receipt = page.getByRole('dialog', { name: 'ใบเสร็จ' });
  await receipt.locator('canvas').waitFor();
  expect((await receipt.getByRole('listitem').allInnerTexts()).join()).toContain(seller.legalName);
});
