import { addDays } from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DeviceMembership } from '../../apps/web/src/sync/index.ts';
import { FakeApi, pairingCode } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';

const CASHIER_PIN = '7316';
const OWNER_PIN = '482915';
const DAY_MS = 86_400_000;
const LOCKED = 'เปิดบิลใหม่ไม่ได้';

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
    pin: CASHIER_PIN,
  });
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
const heading = (name: string) => page.getByRole('heading', { name, exact: true });
const bar = () => page.getByRole('region', { name: 'ค่าสมาชิก', exact: true });
const reminder = () => page.getByRole('region', { name: 'เตือนค่าสมาชิก' });
const soda = () => button(/โซดา/);
const thai = (date: string) =>
  new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(date));
/** ชุดทดสอบแตะเร็วกว่าคน การแตะที่เดิมทันทีหลังจอเปลี่ยนจึงถูกนับเป็นการแตะซ้ำ */
const pauseTaps = () => page.waitForTimeout(550);

/** ใช้ข้อความ เพราะ Vitest แปลงคำสั่ง import ในฟังก์ชันให้เบราว์เซอร์อ่านไม่ได้ */
function run<T>(code: string): Promise<T> {
  return page.evaluate(`(async () => {
    const { deviceStore } = await import('/src/account/device-store.ts');
    const sync = await import('/src/sync/index.ts');
    const { readMembership } = await import('/src/sync/membership.ts');
    const data = await import('/src/storage-test-data.ts');
    const { shopData, skipOpenShift } = await import('/src/sale-test-data.ts');
    const database = await deviceStore.database();
    ${code}
  })()`);
}
const syncNow = () => run<boolean>('return sync.syncNow();');
const known = () => run<DeviceMembership | null>('return readMembership(database);');
const changeRecord = (change: string) =>
  run(`const record = await database.readState('sync');
    await database.writeState('sync', { ...record, ${change} });`);

/** ทั้งหน้าของเจ้าของและเครื่องขายได้วันเดียวกัน `null` คือร้านที่ยังไม่เริ่มนับ */
function setPaid(daysLeft: number | null) {
  if (!api.shopData) throw new Error('ยังไม่มีข้อมูลร้าน');
  const { today } = api.membership;
  const entitlement =
    daysLeft === null ? null : { plan: 'month', paidUntil: addDays(today, daysLeft), graceDays: 7 };
  if (entitlement) api.membership.entitlement = entitlement;
  api.shopData = { ...api.shopData, context: { ...api.shopData.context, entitlement } };
}
async function enter(name = 'ฝน', pin = CASHIER_PIN) {
  await button(new RegExp(`^${name}`)).click();
  for (const digit of pin) await button(digit).click();
}
const enterOwner = () => enter('เจ้าของสมมติ', OWNER_PIN);
async function openShop(daysLeft: number | null, { hasShift = true } = {}) {
  await page.goto(web.origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await page.getByLabel('รหัสจับคู่ 8 หลัก', { exact: true }).fill(pairingCode);
  await button('จับคู่เครื่อง').click();
  await heading('ใครกำลังขาย').waitFor();
  if (hasShift) await run('await skipOpenShift(database);');
  api.shopData = await run(`const page = shopData('vat', data.testId(1, 1), 0);
    // ร้านเปิดทั้งคืน วันที่ขายจึงตรงกับวันตามปฏิทิน
    return { ...page, shops: page.shops.map((shop) => ({ ...shop, dayCutover: '00:00' })) };`);
  setPaid(daysLeft);
  expect(await syncNow()).toBe(true);
}
/** หน้าหยุดขายถามเซิร์ฟเวอร์เองหนึ่งครั้งตอนเปิด ถ้ารอบนั้นเห็นการต่ออายุก่อน ปุ่มจะหายไปก่อนกด */
async function renewAfterAutoCheck(daysLeft: number) {
  expect(await syncNow()).toBe(true);
  setPaid(daysLeft);
}
const setOnline = async (online: boolean) => {
  api.online = online;
  await context.setOffline(!online);
};
async function closeBill() {
  await pauseTaps();
  await button(/^รับเงิน/).click();
  await button('พอดี').click();
  await button('ปิดบิล').click();
  await heading('ปิดบิลแล้ว').waitFor();
  await button('ขายบิลต่อไป').click();
}

describe('เตือนก่อนหยุดขาย', () => {
  it.each([
    [8, false],
    [7, true],
    [0, true],
  ])('เหลือ %i วัน เจ้าของเห็นคำเตือน: %s และคนขายไม่เห็น', async (daysLeft, isWarned) => {
    await openShop(daysLeft);
    await enter();
    await soda().waitFor();
    expect(await known()).toMatchObject({ status: 'active', daysLeft });
    await page.waitForTimeout(300);
    expect(await bar().count()).toBe(0);

    await button('เปลี่ยนคนขาย').click();
    await enterOwner();
    if (isWarned) await reminder().getByText('ใช้ได้ถึง').waitFor();
    await button('ขาย').click();
    await soda().waitFor();
    if (isWarned) {
      await bar()
        .getByText(daysLeft === 0 ? 'วันนี้เป็นวันสุดท้าย' : `เหลืออีก ${daysLeft} วัน`)
        .waitFor();
      await bar().getByRole('button', { name: 'ต่ออายุ' }).click();
      await heading('ค่าสมาชิก').waitFor();
      await button('จ่ายด้วยพร้อมเพย์').waitFor();
    } else {
      await page.waitForTimeout(300);
      expect(await bar().count()).toBe(0);
      await button('สินค้า').click();
      expect(await reminder().count()).toBe(0);
    }
  });

  it('แจ้งโอนแล้วเลิกเตือนในหน้าอื่นของเจ้าของ', async () => {
    api.signInAs('otp');
    api.membership.entitlement = {
      plan: 'month',
      paidUntil: addDays(api.membership.today, -2),
      graceDays: 7,
    };
    await page.goto(web.origin);
    await reminder().getByText('ขายต่อได้ถึง').waitFor();
    await reminder().getByRole('button', { name: 'ต่ออายุ' }).click();
    await button('จ่ายด้วยพร้อมเพย์').click();
    await button('โอนแล้ว แจ้งทีมงาน').click();
    await page.getByLabel('ชื่อบัญชีที่ใช้โอน', { exact: true }).fill('ผู้โอนสมมติ');
    await button('ส่งให้ทีมงานตรวจ').click();
    await page.getByText('รอทีมงานตรวจเงินเข้า').waitFor();
    await button('พนักงาน').click();
    await heading('พนักงาน').waitFor();
    await page.waitForTimeout(300);
    expect(await reminder().count()).toBe(0);
  });

  it('ร้านที่ไม่มีข้อมูล หรือข้อมูลอ่านไม่ออก ขายได้ไม่จำกัด', async () => {
    await openShop(null);
    await enter();
    await soda().waitFor();
    expect(await known()).toBeNull();
    await run(`const context = await database.readState('context');
      await database.writeState('context',
        { ...context, entitlement: { plan: 'month', paidUntil: 'ไม่ใช่วันที่', graceDays: 7 } });`);
    expect(await known()).toBeNull();
    await soda().click();
    await button('รับเงิน 12.00').waitFor();
    expect(await bar().count()).toBe(0);
  });
});

describe('หยุดเปิดบิลใหม่', () => {
  it('วันสุดท้ายของช่วงผ่อนผันขายได้ วันถัดมาหยุดแม้ไม่มีเน็ต และปิดกะได้', async () => {
    await openShop(-7);
    await enter();
    await bar()
      .getByText(`ขายต่อได้ถึง ${thai(api.membership.today)}`)
      .waitFor();
    await setOnline(false);
    await soda().click();
    await pauseTaps();
    // ผ่านไปหนึ่งวันโดยไม่ต่อเน็ต บิลที่ทำค้างยังปิดได้
    await changeRecord(`seenAt: record.seenAt - ${DAY_MS}`);
    await bar().getByText('ปิดบิลนี้ได้ แต่เปิดบิลใหม่ไม่ได้').waitFor();
    await closeBill();
    await heading(LOCKED).waitFor();
    // สแกนแล้วต้องไม่เปิดบิล
    await page.keyboard.type('8850000000013');
    await page.keyboard.press('Enter');
    expect(await run('return (await sync.readCart(database)).lines;')).toEqual([]);
    await button('ต่ออายุแล้ว ตรวจอีกครั้ง').click();
    await page.getByText('ยังต่อเซิร์ฟเวอร์ไม่ได้').waitFor();

    await button('กะ').click();
    await heading('นับเงินในลิ้นชัก').waitFor();
    // บิลที่ปิดก่อนหยุดส่งขึ้นตามปกติ
    await setOnline(true);
    await expect.poll(() => api.received.size, { timeout: 15_000 }).toBe(1);
  });

  it('บิลที่พักไว้ยังเรียกมาปิดและลบได้', async () => {
    await openShop(-7);
    await enter();
    await soda().waitFor();
    await run(`for (const index of [1, 2]) {
      const line = { ...data.testCartLine(1), unitPriceSatang: index * 1000 };
      await sync.holdBill(database, { ...sync.EMPTY_CART, lines: [line],
        id: data.testId(20, index), heldAt: new Date().toISOString() });
    }`);
    setPaid(-8);
    expect(await syncNow()).toBe(true);
    await heading(LOCKED).waitFor();
    await button('พักไว้ 2 บิล เปิดดู').click();
    await pauseTaps();
    await button(/^ลบบิลที่พักเมื่อ .* ยอด 20.00$/).click();
    await button('ลบบิล').click();
    await pauseTaps();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^ขายบิลนี้ต่อ .* ยอด 10.00$/ })
      .click();
    await button('รับเงิน 10.00').waitFor();
    await closeBill();
    await heading(LOCKED).waitFor();
    expect(await run('return sync.readHeldBills(database);')).toEqual([]);
  });

  it('ยังไม่เปิดกะ บอกให้ต่ออายุแทนการเปิดกะ', async () => {
    await openShop(-8, { hasShift: false });
    await enter();
    await heading(LOCKED).waitFor();
    expect(await button('เปิดกะและเริ่มขาย').count()).toBe(0);
    await renewAfterAutoCheck(20);
    await button('ต่ออายุแล้ว ตรวจอีกครั้ง').click();
    await button('เปิดกะและเริ่มขาย').waitFor();
  });

  it('คนขายส่งต่อให้เจ้าของใส่ PIN แล้วไปหน้าจ่ายเลย ทีมงานยืนยันแล้วขายได้ทันที', async () => {
    await openShop(-8);
    await enter();
    await heading(LOCKED).waitFor();
    await button('ต่ออายุแล้ว ตรวจอีกครั้ง').click();
    await page.getByText('ยังไม่พบการต่ออายุ').waitFor();
    await button('ให้เจ้าของต่ออายุ').click();
    await enterOwner();
    await button('จ่ายด้วยพร้อมเพย์').waitFor();
    await button('ขาย').click();
    await heading(LOCKED).waitFor();
    await renewAfterAutoCheck(30);
    await button('ต่ออายุแล้ว ตรวจอีกครั้ง').click();
    await soda().waitFor();
    expect(await bar().count()).toBe(0);
  });

  it('ไม่ได้ต่อเน็ตครบ 14 วันด้วย ให้ต่อเน็ตก่อน', async () => {
    await openShop(-8);
    await setOnline(false);
    await changeRecord(`offlineMs: ${15 * DAY_MS}`);
    await enter();
    await heading('ต่อเน็ตก่อนเปิดบิลใหม่').waitFor();
    expect(await heading(LOCKED).count()).toBe(0);
  });
});

describe('นาฬิกาเครื่อง', () => {
  it('หมุนย้อนตอนไม่มีเน็ตแล้วไม่ได้วันขายเพิ่ม', async () => {
    await openShop(-7);
    await setOnline(false);
    await changeRecord(`seenAt: record.seenAt - ${DAY_MS}`);
    // รอบส่งจดเวลาที่ผ่านไปแล้ว จากนั้นหมุนนาฬิกากลับ 5 วัน
    await syncNow();
    await changeRecord(`seenAt: record.seenAt + ${5 * DAY_MS}`);
    expect(await known()).toMatchObject({ status: 'blocked' });
    await syncNow();
    expect(await known()).toMatchObject({ status: 'blocked' });
  });

  it.each([-40, 40])('ตั้งผิด %i วันแต่ต่อเน็ตอยู่ นับวันตามเซิร์ฟเวอร์', async (days) => {
    await openShop(3);
    await page.clock.install({ time: Date.now() + days * DAY_MS });
    await page.reload();
    await heading('ใครกำลังขาย').waitFor();
    expect(await syncNow()).toBe(true);
    expect(await known()).toMatchObject({ status: 'active', daysLeft: 3 });
  });

  it('นาฬิกากระโดดไปข้างหน้าระหว่างต่อเน็ต หน้าหยุดขายถามเซิร์ฟเวอร์เองแล้วขายต่อได้', async () => {
    await openShop(3);
    await changeRecord(`seenAt: record.seenAt - ${12 * DAY_MS}`);
    await enter();
    await soda().waitFor();
    await expect.poll(known).toMatchObject({ status: 'active', daysLeft: 3 });
    expect(await heading(LOCKED).count()).toBe(0);
  });
});

describe('เจ้าของเข้าใช้ตอนไม่มีเน็ต', () => {
  it('เห็นวันหมดอายุที่เครื่องรู้ ต่อเน็ตแล้วใส่ PIN ไปหน้าจ่ายได้', async () => {
    await openShop(-3);
    await setOnline(false);
    await enterOwner();
    await bar().getByRole('button', { name: 'ต่ออายุ' }).click();
    const paidUntil = addDays(api.membership.today, -3);
    await page.getByText(`หมดอายุเมื่อ ${thai(paidUntil)}`).waitFor();
    await page.getByText('ต่อเน็ตแล้วใส่ PIN อีกครั้ง').waitFor();
    await expectAccessible(page);
    await setOnline(true);
    await button('ใส่ PIN อีกครั้ง').click();
    await enterOwner();
    await button('จ่ายด้วยพร้อมเพย์').waitFor();

    // เน็ตหลุดหลังเข้าใช้แล้ว ยังเห็นวันที่เครื่องรู้
    await button('พนักงาน').click();
    await setOnline(false);
    await button('ค่าสมาชิก').click();
    await page.getByText('เท่าที่เครื่องนี้รู้').waitFor();
  });
});

const SCREENS = [360, 600, 1280].flatMap((width) =>
  (['normal', 'large'] as const).map((size) => ({ width, size })),
);
it.each(SCREENS)('จอ $width px ตัวหนังสือ $size ใช้ได้ทุกสถานะ', async ({ width, size }) => {
  await page.setViewportSize({ width, height: 800 });
  await openShop(5);
  await page.evaluate((text) => {
    document.documentElement.dataset.textSize = text;
  }, size);
  const shoot = async (name: string) => {
    await page.waitForTimeout(150);
    await expectAccessible(page);
    const { scrollWidth, clientWidth } = await page.evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement;
      return { scrollWidth, clientWidth };
    });
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    await page.screenshot({
      path: `test-results/ui/membership-limit-${width}-${size}-${name}.png`,
    });
  };
  await enterOwner();
  await reminder().waitFor();
  await shoot('reminder');
  await button('ขาย').click();
  await bar().waitFor();
  await shoot('warning');
  await button('เปลี่ยนคนขาย').click();
  setPaid(-3);
  expect(await syncNow()).toBe(true);
  await enter();
  await bar().getByText('ขายต่อได้ถึง').waitFor();
  await soda().waitFor();
  await shoot('grace');
  await soda().click();
  setPaid(-8);
  expect(await syncNow()).toBe(true);
  await bar().getByText('ปิดบิลนี้ได้').waitFor();
  await shoot('last-bill');
  await run('await sync.saveCart(database, sync.EMPTY_CART);');
  await page.reload();
  await page.evaluate((text) => {
    document.documentElement.dataset.textSize = text;
  }, size);
  await enter();
  await heading(LOCKED).waitFor();
  await button('ต่ออายุแล้ว ตรวจอีกครั้ง').click();
  await page.getByText('ยังไม่พบการต่ออายุ').waitFor();
  await shoot('lock');
});
