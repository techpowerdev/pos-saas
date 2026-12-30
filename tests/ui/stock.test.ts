import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeApi, pairingCode } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';

const WATER = '01900000-0000-7000-8006-000000000001';
const SODA = '01900000-0000-7000-8006-000000000002';
const SHALLOT = '01900000-0000-7000-8006-00000000000d';
const TABLE_HINT = 'ของที่โต๊ะสั่งแล้ว ไม่ต้องนับรวม แม้ยังไม่ได้เสิร์ฟ';
const PULL_STOCK = 'GET /v1/sync/stock';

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
  context = await web.browser.newContext({
    viewport: { width: 1280, height: 800 },
    reducedMotion: 'reduce',
  });
  context.setDefaultTimeout(10_000);
  await api.attach(context);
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
const field = (label: string) => page.getByLabel(label, { exact: true });
const heading = (name: string, target = page) => target.getByRole('heading', { name, exact: true });
const row = (name: string, target = page) => target.getByRole('listitem').filter({ hasText: name });
const dialog = (name: string | RegExp) => page.getByRole('dialog', { name });
const recent = () => page.getByRole('region', { name: 'รายการล่าสุด' }).getByRole('listitem');

async function typePin(pin: string, target = page) {
  for (const digit of pin) await button(digit, target).click();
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
const syncNow = () => run<boolean>('return sync.syncNow();');
const setOnline = async (online: boolean) => {
  api.online = online;
  await context.setOffline(!online);
};
/** บิลที่ขายสินค้าที่ตัดสต๊อก เหมือนที่หน้ารับเงินจะบันทึก */
const sell = (productId: string, qtyMilli: number, target = page) =>
  run(
    `await sync.recordOperations(database, [{
       opId: crypto.randomUUID(), type: 'order.create', entityId: crypto.randomUUID(),
       occurredAt: new Date().toISOString(),
       payload: { lines: [{ productId: '${productId}', qtyMilli: ${qtyMilli}, trackStock: true }] },
     }]);`,
    target,
  );

async function openDevice(
  person: 'ฝน' | 'เจ้าของสมมติ' = 'ฝน',
  /** ราคาของทุกสินค้า */
  priceSatang: number | null = null,
) {
  await page.goto(web.origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await field('รหัสจับคู่ 8 หลัก').fill(pairingCode);
  await button('จับคู่เครื่อง').click();
  await heading('ใครกำลังขาย').waitFor();
  api.shopData = await run(`
    await skipOpenShift(database);
    const page = shopData('vat', data.testId(1, 1), 0);
    page.products[0].lowStockMilli = 5000;
    page.products[4].trackStock = false;
    for (const product of page.products) product.priceSatang = ${priceSatang} ?? product.priceSatang;
    return page;`);
  expect(await syncNow()).toBe(true);
  await enter(person);
}
async function enter(person: 'ฝน' | 'เจ้าของสมมติ', target = page) {
  await button(new RegExp(`^${person}`), target).click();
  await typePin(person === 'ฝน' ? '7316' : '482915', target);
  await button('สินค้า', target).click();
  await heading('สินค้า', target).waitFor();
}
/** เหมือนได้ข้อมูลร้านหลังเจ้าของเปลี่ยนสวิตช์โต๊ะ */
const setTables = (tables: boolean) =>
  run(
    `await database.shops.toCollection().modify((shop) => { shop.modules = { tables: ${tables} }; });`,
  );
async function openWater() {
  await button(/^น้ำดื่ม/).click();
  await button('รับเข้าหรือปรับยอด').waitFor();
}
async function adjust(kind: string, quantity: string, submit: string | RegExp) {
  await button('รับเข้าหรือปรับยอด').click();
  await page.getByRole('button', { name: kind, exact: true }).click();
  await dialog(/^ปรับสต๊อก/)
    .getByRole('textbox')
    .fill(quantity);
  await button(submit).click();
}
const onHand = (text: string) => page.getByText(text, { exact: true }).waitFor();

describe('เครื่องขาย', () => {
  it('คนขายเห็นราคาและคงเหลือ ไม่เห็นต้นทุน และแก้สินค้าไม่ได้', async () => {
    api.onHand.set(WATER, 5000).set(SODA, 1_200_000);
    await openDevice();
    await row('น้ำดื่ม').getByText('เหลือ 5 ชิ้น').waitFor();
    await row('น้ำดื่ม').getByText('ใกล้หมด').waitFor();
    await row('โซดา').getByText('เหลือ 1,200 ชิ้น').waitFor();
    expect(await row('โซดา').getByText('ใกล้หมด').count(), 'ไม่ได้ตั้งจำนวนเตือน').toBe(0);
    await openWater();
    await heading('น้ำดื่ม 600 มล.').waitFor();
    expect(await page.getByText('ต้นทุน').count()).toBe(0);
    for (const name of ['บันทึก', 'เลิกขายสินค้านี้', 'เพิ่มสินค้า']) {
      expect(await button(name).count(), name).toBe(0);
    }
    await page.getByRole('main').getByRole('button', { name: 'สินค้า', exact: true }).click();
    await button(/^น้ำส้มคั้น/).click();
    await page.getByText('ไม่ตัดสต๊อก').waitFor();
    expect(await button('รับเข้าหรือปรับยอด').count()).toBe(0);
  });

  it('ไม่มีเน็ตรับเข้าและตัดของเสียได้ ยอดเปลี่ยนทันที ต่อเน็ตแล้วส่งเอง', async () => {
    api.onHand.set(WATER, 12_000);
    await openDevice();
    await setOnline(false);
    await openWater();
    await onHand('12 ชิ้น');
    await adjust('รับเข้า', '24', 'บันทึก จาก 12 เป็น 36');
    await page.getByText('บันทึกรับเข้าแล้ว เหลือ 36 ชิ้น').waitFor();
    await onHand('36 ชิ้น');
    await adjust('ของเสีย', '2', 'บันทึก จาก 36 เป็น 34');
    await onHand('34 ชิ้น');
    expect(await recent().count()).toBe(2);
    expect(await recent().first().innerText()).toMatch(/ของเสีย[\s\S]*รอส่ง[\s\S]*−2/);
    await page.getByText('ดูรายการของทั้งร้านได้เมื่อมีเน็ต').waitFor();

    await setOnline(true);
    await expect.poll(() => api.received.size, { timeout: 15_000 }).toBe(2);
    await recent().first().getByText('ฝน').waitFor();
    await expect.poll(() => page.getByText('รอส่ง').count()).toBe(0);
    expect(await recent().count()).toBe(2);
    expect(api.onHand.get(WATER)).toBe(34_000);
    await onHand('34 ชิ้น');
  });

  it('ยอดไม่กระโดดหรือหักซ้ำก่อน ระหว่าง และหลังส่ง และตรงกันสองแท็บ', async () => {
    api.onHand.set(WATER, 12_000);
    await openDevice();
    const other = await newPage();
    await other.goto(web.origin);
    await enter('ฝน', other);
    await openWater();
    await onHand('12 ชิ้น');
    await page.evaluate(() => {
      const seen: string[] = [];
      Object.assign(window, { seen });
      const note = () => {
        const text = document.querySelector('[class*="onHand"] > strong')?.textContent ?? '';
        if (seen.at(-1) !== text) seen.push(text);
      };
      note();
      new MutationObserver(note).observe(document.body, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    });
    // ส่งแล้วแต่ยังดึงยอดใหม่ไม่ได้
    api.overrides.set(PULL_STOCK, FakeApi.refuse(500, 'internal', 'ระบบขัดข้อง'));
    await sell(WATER, 2000);
    await onHand('10 ชิ้น');
    await expect.poll(() => api.received.size).toBe(1);
    // เซิร์ฟเวอร์จำลองไม่หักบิลเอง
    api.onHand.set(WATER, 10_000);
    await syncNow();
    api.overrides.clear();
    expect(await syncNow()).toBe(true);
    await sell(WATER, 1000, other);
    await onHand('9 ชิ้น');
    await expect.poll(() => api.received.size).toBe(2);
    api.onHand.set(WATER, 9000);
    expect(await syncNow()).toBe(true);
    await page.waitForTimeout(200);
    expect(await page.evaluate('window.seen')).toEqual(['12 ชิ้น', '10 ชิ้น', '9 ชิ้น']);
    await row('น้ำดื่ม', other).getByText('เหลือ 9 ชิ้น').waitFor();
  });

  it('คนขายนับใหม่ต้องให้เจ้าของใส่ PIN แม้ไม่มีเน็ต ปิดหน้าต่างแล้วไม่บันทึก', async () => {
    api.onHand.set(WATER, 12_000);
    await openDevice();
    await setOnline(false);
    await openWater();
    await adjust('นับใหม่', '9', 'บันทึก จาก 12 เป็น 9');
    const approval = dialog('ให้เจ้าของใส่ PIN');
    await approval.getByText('นับใหม่ น้ำดื่ม 600 มล. จาก 12 เป็น 9 ชิ้น').waitFor();
    await page.keyboard.press('Escape');
    await approval.waitFor({ state: 'detached' });
    await button('บันทึก จาก 12 เป็น 9').click();
    await typePin('482915');
    await onHand('9 ชิ้น');
    await setOnline(true);
    await expect.poll(() => api.received.size, { timeout: 15_000 }).toBe(1);
    expect([...api.received.values()]).toMatchObject([
      {
        type: 'stock.move',
        payload: {
          kind: 'count',
          productId: WATER,
          qtyMilli: 9000,
          staffId: api.staff[1]?.id,
          approvedBy: api.staff[0]?.id,
        },
      },
    ]);
    // ส่งแล้วยังบอกจำนวนที่นับได้ ไม่ใช่ส่วนต่าง
    await expect
      .poll(() => recent().allTextContents())
      .toEqual([expect.stringMatching(/^นับใหม่(?!.*รอส่ง).*ได้ 9$/)]);
  });

  it.each([true, false])('ร้านใช้โต๊ะ %s บอกคนนับเรื่องของที่โต๊ะสั่งแล้วเฉพาะตอนนับ', async (tables) => {
    api.onHand.set(WATER, 12_000);
    await openDevice();
    await setTables(tables);
    await openWater();
    await button('รับเข้าหรือปรับยอด').click();
    await dialog(/^ปรับสต๊อก/).waitFor();
    expect(await page.getByText(TABLE_HINT).count()).toBe(0);
    await button('นับใหม่').click();
    await page.getByText('เรื่องนี้ต้องให้เจ้าของใส่ PIN').waitFor();
    await expect.poll(() => page.getByText(TABLE_HINT).count()).toBe(tables ? 1 : 0);
  });

  it('เจ้าของที่ใช้เครื่องอยู่นับใหม่ได้โดยไม่ถาม PIN ซ้ำ', async () => {
    // หน้าของเจ้าของอ่านสินค้าจากเซิร์ฟเวอร์ ส่วนยอดมาจากในเครื่อง
    api.addProduct({ id: WATER, name: 'น้ำดื่ม', trackStock: true, onHandMilli: 12_000 });
    await openDevice('เจ้าของสมมติ');
    await openWater();
    await onHand('12 ชิ้น');
    await adjust('นับใหม่', '0', 'บันทึก จาก 12 เป็น 0');
    await onHand('0 ชิ้น');
    await expect.poll(() => api.onHand.get(WATER)).toBe(0);
    expect(api.calls).not.toContain('POST /v1/stock-movements');
  });

  it('ยังไม่เคยได้ยอดบอกว่ายังไม่รู้ ไม่ใช่ 0 แต่รับเข้าได้ และได้ยอดแล้วรวมที่รับเข้าไว้', async () => {
    api.onHand.set(WATER, 12_000);
    api.overrides.set(PULL_STOCK, FakeApi.refuse(500, 'internal', 'ระบบขัดข้อง'));
    await page.goto(web.origin);
    await button('จับคู่เครื่องนี้กับร้าน').click();
    await field('รหัสจับคู่ 8 หลัก').fill(pairingCode);
    await button('จับคู่เครื่อง').click();
    await heading('ใครกำลังขาย').waitFor();
    api.shopData = await run(`await skipOpenShift(database);
      return shopData('vat', data.testId(1, 1), 0);`);
    await syncNow();
    await enter('ฝน');
    expect(await row('น้ำดื่ม').getByText('เหลือ').count()).toBe(0);
    await openWater();
    await onHand('ยังไม่รู้ยอด');
    await adjust('รับเข้า', '3', 'บันทึก');
    await page.getByText('บันทึกรับเข้าแล้ว', { exact: true }).waitFor();
    await expect.poll(() => api.received.size).toBe(1);
    api.overrides.clear();
    await syncNow();
    await onHand('15 ชิ้น');
  });

  it('นาฬิกาเดินหน้าก่อนกดบันทึก ถามเวลาก่อน แล้วบันทึกด้วยเวลาจริง', async () => {
    api.onHand.set(WATER, 12_000);
    await page.clock.install();
    await openDevice();
    await openWater();
    await setOnline(false);
    await button('รับเข้าหรือปรับยอด').click();
    await dialog(/^ปรับสต๊อก/)
      .getByRole('textbox')
      .fill('3');
    await page.clock.setSystemTime(Date.now() + 5 * 3_600_000);
    await button('บันทึก จาก 12 เป็น 15').click();
    await button('ลองต่อเน็ตอีกครั้ง').waitFor();
    expect(await run('return database.operations.count();')).toBe(0);
    // เน็ตกลับมาแล้วแอปถามเซิร์ฟเวอร์และปิดหน้าถามเวลาเอง
    await setOnline(true);
    await button('ลองต่อเน็ตอีกครั้ง').waitFor({ state: 'hidden' });
    await heading('กำลังเช็กเวลา').waitFor({ state: 'hidden' });
    await button('บันทึก จาก 12 เป็น 15').click();
    await expect.poll(() => api.received.size).toBe(1);
    const [operation] = api.received.values();
    const wrongMs = Date.parse(operation?.occurredAt ?? '') - Date.now();
    expect(Math.abs(wrongMs)).toBeLessThan(60_000);
  });

  it('จำนวนที่ผิดบอกวิธีแก้ ขายเป็นชิ้นใส่เศษไม่ได้ ขายตามน้ำหนักใส่ได้', async () => {
    api.onHand.set(SHALLOT, 1500);
    await openDevice();
    await openWater();
    await adjust('รับเข้า', '1.5', /^บันทึก/);
    await page.getByText('ใส่เป็นจำนวนเต็ม').waitFor();
    await dialog(/^ปรับสต๊อก/)
      .getByRole('textbox')
      .fill('0');
    await button('บันทึก จาก 0 เป็น 0').click();
    await page.getByText('ใส่จำนวนมากกว่า 0').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('main').getByRole('button', { name: 'สินค้า', exact: true }).click();
    await button(/^หอมแดง/).click();
    await adjust('ใช้เอง', '0.25', 'บันทึก จาก 1.5 เป็น 1.25');
    await onHand('1.25 กก.');
    await expect.poll(() => api.onHand.get(SHALLOT)).toBe(1250);
  });

  it('เครื่องอื่นขาย เปิดแอปใหม่แล้วได้ยอดล่าสุด', async () => {
    api.onHand.set(WATER, 12_000);
    await openDevice();
    await row('น้ำดื่ม').getByText('เหลือ 12 ชิ้น').waitFor();
    api.onHand.set(WATER, 7000);
    await page.reload();
    await enter('ฝน');
    await row('น้ำดื่ม').getByText('เหลือ 7 ชิ้น').waitFor();
  });
});

describe('หน้าขาย', () => {
  const bill = () => page.getByRole('region', { name: 'บิล' });
  const billRow = (name: string) => bill().getByRole('listitem').filter({ hasText: name });
  const tile = (name: string) => page.locator('[class*="grid"] button').filter({ hasText: name });
  const openSale = async (priceSatang: number | null = null) => {
    await openDevice('ฝน', priceSatang);
    await button('ขาย').click();
    await tile('โซดา').waitFor();
  };

  it('ใส่บิลเกินคงเหลือแล้วเตือนที่แถวนั้น แต่ใส่ต่อและรับเงินได้ ลดจำนวนแล้วเลิกเตือน', async () => {
    api.onHand.set(SODA, 3000).set(SHALLOT, 500);
    await openSale();
    for (let count = 0; count < 3; count += 1) await tile('โซดา').click();
    expect(await bill().getByText('แต่ขายต่อได้').count(), 'ใส่เท่าที่เหลือพอดี').toBe(0);
    await tile('โซดา').click();
    await billRow('โซดา').getByText('เหลือในสต๊อก 3 แต่ขายต่อได้').waitFor();
    await bill().getByRole('status').getByText('เหลือในสต๊อก 3 แต่ขายต่อได้: โซดา').waitFor();
    await tile('โซดา').click();
    await button('รับเงิน 60.00').click();
    await page.getByRole('region', { name: 'รับเงิน', exact: true }).waitFor();
    await button('กลับไปที่บิล').click();
    for (let count = 0; count < 2; count += 1) await button('ลดจำนวน โซดา').click();
    await bill().getByText('แต่ขายต่อได้').waitFor({ state: 'detached' });

    // ชั่งสองครั้งได้สองแถว แต่ละแถวไม่เกิน รวมกันแล้วเกิน จึงเตือนที่แถวท้าย
    for (let count = 0; count < 2; count += 1) {
      await tile('หอมแดง').click();
      for (const key of ['3', '00']) await button(key).click();
      await button(/^ใส่บิล/).click();
      await page.waitForTimeout(500);
    }
    await billRow('หอมแดง').last().getByText('เหลือในสต๊อก 0.5 แต่ขายต่อได้').waitFor();
    expect(await billRow('แต่ขายต่อได้').count()).toBe(1);
  });

  it('บอกจำนวนเฉพาะสินค้าที่ใกล้หมด และเปลี่ยนตามการขายและยอดใหม่โดยไม่ต้องเปิดใหม่', async () => {
    api.onHand.set(WATER, 6000).set(SODA, 1000);
    await openSale();
    await tile('น้ำดื่ม').click();
    expect(await page.getByText(/^เหลือ/).count()).toBe(0);
    await setOnline(false);
    await sell(WATER, 2000);
    await tile('น้ำดื่ม').getByText('เหลือ 4', { exact: true }).waitFor();
    expect(await tile('โซดา').getByText('เหลือ').count(), 'ไม่ได้ตั้งจำนวนเตือน').toBe(0);
    // ขายจนติดลบยังใส่บิลได้
    await sell(WATER, 5000);
    await tile('น้ำดื่ม').getByText('เหลือ −1', { exact: true }).waitFor();
    await tile('น้ำดื่ม').click();
    await billRow('น้ำดื่ม').getByText('ในสต๊อกไม่เหลือแล้ว แต่ขายต่อได้').waitFor();
    await setOnline(true);
    await expect.poll(() => api.received.size, { timeout: 15_000 }).toBe(2);
    api.onHand.set(WATER, 20_000);
    expect(await syncNow()).toBe(true);
    await expect.poll(() => tile('น้ำดื่ม').getByText('เหลือ').count()).toBe(0);
    await expect.poll(() => bill().getByText('แต่ขายต่อได้').count()).toBe(0);
  });

  it('ไม่ตัดสต๊อก หรือยังไม่เคยได้ยอด ไม่เตือน', async () => {
    api.overrides.set(PULL_STOCK, FakeApi.refuse(500, 'internal', 'ระบบขัดข้อง'));
    await page.goto(web.origin);
    await button('จับคู่เครื่องนี้กับร้าน').click();
    await field('รหัสจับคู่ 8 หลัก').fill(pairingCode);
    await button('จับคู่เครื่อง').click();
    await heading('ใครกำลังขาย').waitFor();
    api.shopData = await run(`
    await skipOpenShift(database);
      const page = shopData('vat', data.testId(1, 1), 0);
      page.products[0].lowStockMilli = 5000;
      page.products[1].trackStock = false;
      return page;`);
    await syncNow();
    await enter('ฝน');
    await button('ขาย').click();
    await tile('น้ำดื่ม').click();
    await tile('โซดา').click();
    await billRow('โซดา').waitFor();
    expect(await page.getByText(/เหลือ/).count()).toBe(0);
    // ได้ยอดแล้วจึงเตือนเฉพาะสินค้าที่ตัดสต๊อก
    api.overrides.clear();
    expect(await syncNow()).toBe(true);
    await billRow('น้ำดื่ม').getByText('ในสต๊อกไม่เหลือแล้ว').waitFor();
    expect(await billRow('โซดา').getByText('ในสต๊อก').count()).toBe(0);
  });

  it('มือถือเตือนใต้รายการสินค้าทันทีที่แตะหรือสแกนเกิน และหายเมื่อใส่อย่างอื่น', async () => {
    api.onHand.set(WATER, 1000).set(SODA, 9000);
    await page.setViewportSize({ width: 360, height: 800 });
    await openSale();
    const said = (text: string) =>
      page.getByRole('region', { name: 'สินค้า' }).getByRole('status').getByText(text);
    await tile('น้ำดื่ม').click();
    await tile('น้ำดื่ม').click();
    await said('เหลือในสต๊อก 1 แต่ขายต่อได้: น้ำดื่ม 600 มล.').waitFor();
    await page.keyboard.type('8850000000013');
    await page.keyboard.press('Enter');
    await said('สแกนแล้ว: น้ำดื่ม 600 มล. เหลือในสต๊อก 1 แต่ขายต่อได้').waitFor();
    await tile('โซดา').click();
    await said('แต่ขายต่อได้').waitFor({ state: 'detached' });
  });

  it.each([
    [360, 640, 'normal', null],
    [360, 800, 'large', null],
    [600, 960, 'normal', null],
    // ยอดข้ามหลักพันและหลักหมื่นระหว่างแตะ
    [360, 800, 'normal', 134_500],
    [360, 800, 'large', 134_500],
  ])(
    'จอ %i×%i ตัวหนังสือ %s ราคา %s แตะแถวล่างสุดรัว ๆ ตั้งแต่บิลว่างจนเกิน ได้ครบทุกครั้ง',
    async (width, height, size, priceSatang) => {
      // คำเตือนจึงโผล่ตอนแตะครั้งที่ 4
      for (let item = 1; item <= 14; item += 1) {
        api.onHand.set(WATER.slice(0, -2) + item.toString(16).padStart(2, '0'), 3000);
      }
      await page.setViewportSize({ width, height });
      await openSale(priceSatang);
      await page.evaluate((value) => {
        document.documentElement.dataset.textSize = value;
      }, size);
      const area = await page.locator('[class*="gridScroll"]').boundingBox();
      if (!area) throw new Error('ไม่เห็นรายการสินค้า');
      const bottom = area.y + area.height;
      const boxes = await Promise.all(
        (
          await tile('')
            .filter({ hasNotText: /หมด$|\/กก\.|\/เมตร/ })
            .all()
        ).map((item) => item.boundingBox()),
      );
      const lowest = boxes.findLast((box) => box && box.y + 12 < bottom);
      if (!lowest) throw new Error('ไม่เห็นสินค้าแถวล่างสุด');
      const y = Math.min(lowest.y + lowest.height, bottom) - 6;
      for (let count = 0; count < 8; count += 1) {
        await page.mouse.click(lowest.x + 40, y);
        await page.waitForTimeout(100);
      }
      await button(/^ดูบิล 8 รายการ/).waitFor();
      await page.getByRole('status').getByText('เหลือในสต๊อก 3 แต่ขายต่อได้').first().waitFor();
      expect(await page.locator('[class*="gridScroll"]').boundingBox()).toEqual(area);
    },
  );
});

describe('มือถือเจ้าของ', () => {
  async function openPhone(onHandMilli = 12_000) {
    const milk = api.addProduct({
      name: 'นมสด',
      unitName: 'ขวด',
      trackStock: true,
      onHandMilli,
    });
    api.signInAs('otp');
    await page.goto(web.origin);
    await button('สินค้า').click();
    await button(/^นมสด/).click();
    await button('รับเข้าหรือปรับยอด').waitFor();
    return milk;
  }

  it('คำตอบหาย กดซ้ำไม่ได้สองรายการ และยอดในรายการสินค้าเปลี่ยนด้วย', async () => {
    const milk = await openPhone();
    api.loseReplyTo = 'POST /v1/stock-movements';
    await adjust('รับเข้า', '6', 'บันทึก จาก 12 เป็น 18');
    await page.getByText('อาจบันทึกไปแล้ว').waitFor();
    expect(
      await dialog(/^ปรับสต๊อก/)
        .getByRole('textbox')
        .isDisabled(),
    ).toBe(true);
    await button('บันทึก จาก 12 เป็น 18').click();
    await onHand('18 ขวด');
    expect(api.movements).toHaveLength(1);
    expect(api.onHand.get(milk.id)).toBe(18_000);
    await recent().getByText('+6').waitFor();
    await page.getByRole('main').getByRole('button', { name: 'สินค้า', exact: true }).click();
    await row('นมสด').getByText('เหลือ 18 ขวด').waitFor();
  });

  it('มีการนับที่ใหม่กว่าแล้ว จอบอกว่ายอดไม่เปลี่ยน', async () => {
    await openPhone();
    api.overrides.set('POST /v1/stock-movements', {
      status: 201,
      json: { onHandMilli: 7000, superseded: true },
    });
    await adjust('นับใหม่', '9', 'บันทึก จาก 12 เป็น 9');
    await page.getByText('ยอดไม่เปลี่ยน เพราะมีการนับที่ใหม่กว่าแล้ว เหลือ 7 ขวด').waitFor();
  });

  it('ร้านใช้โต๊ะ บอกคนนับว่าไม่ต้องนับของที่โต๊ะสั่งแล้ว', async () => {
    api.usesTables = true;
    await openPhone();
    await button('รับเข้าหรือปรับยอด').click();
    await button('นับใหม่').click();
    await page.getByText(TABLE_HINT).waitFor();
  });

  it('ตั้งจำนวนที่เตือนแล้วขึ้นว่าใกล้หมด', async () => {
    const milk = await openPhone(4000);
    await field('เตือนเมื่อเหลือไม่เกิน (ถ้ามี)').fill('x');
    await button('บันทึก').click();
    await page.getByText('ใส่เป็นจำนวนเต็ม').waitFor();
    await field('เตือนเมื่อเหลือไม่เกิน (ถ้ามี)').fill('4');
    await button('บันทึก').click();
    await row('นมสด').getByText('ใกล้หมด').waitFor();
    expect(api.catalog.products.find(({ id }) => id === milk.id)?.lowStockMilli).toBe(4000);
  });

  it('เปิดตัดสต๊อกให้สินค้าเดิม บอกให้นับใหม่', async () => {
    api.addProduct({ name: 'โซดา' });
    api.signInAs('otp');
    await page.goto(web.origin);
    await button('สินค้า').click();
    await button(/^โซดา/).click();
    expect(await button('รับเข้าหรือปรับยอด').count()).toBe(0);
    await page.getByRole('switch', { name: 'ตัดสต๊อก' }).click();
    await page.getByText('บันทึกแล้วกด “นับใหม่” ก่อนขาย').waitFor();
  });
});

describe.each([
  [360, 'normal'],
  [360, 'large'],
  [600, 'normal'],
  [600, 'large'],
  [960, 'normal'],
  [960, 'large'],
  [1280, 'normal'],
] as const)('จอกว้าง %i px ตัวหนังสือแบบ %s', (width, textSize) => {
  it('ทุกหน้าของสต๊อกไม่ล้นและผ่านตัวตรวจ', async () => {
    api.onHand.set(WATER, 3000).set(SODA, 999_999_000);
    const look = async (name: string) => {
      await page.evaluate(() => document.fonts.ready);
      await expectAccessible(page);
      await page.screenshot({ path: `test-results/ui/stock-${width}-${textSize}-${name}.png` });
    };
    await page.setViewportSize({ width, height: 800 });
    await openDevice();
    await row('น้ำดื่ม').getByText('ใกล้หมด').waitFor();
    await page.evaluate((value) => {
      document.documentElement.dataset.textSize = value;
    }, textSize);
    await look('list');
    await openWater();
    await adjust('ของเสีย', '1', /^บันทึก/);
    await recent().first().waitFor();
    await look('product');
    await setTables(true);
    await button('รับเข้าหรือปรับยอด').click();
    await page.getByRole('button', { name: 'นับใหม่', exact: true }).click();
    await dialog(/^ปรับสต๊อก/)
      .getByRole('textbox')
      .fill('1000000');
    await page.getByText(TABLE_HINT).waitFor();
    await look('count');

    await page.keyboard.press('Escape');
    await setTables(false);
    await button('ขาย').click();
    const tile = page.locator('[class*="grid"] button').filter({ hasText: 'น้ำดื่ม' });
    await tile.getByText('เหลือ 2', { exact: true }).waitFor();
    for (let count = 0; count < 3; count += 1) await tile.click();
    await look('sale');
    if (width < 960) await button(/^ดูบิล/).click();
    await page
      .getByRole('region', { name: 'บิล' })
      .getByRole('listitem')
      .getByText('เหลือในสต๊อก 2')
      .waitFor();
    await look('bill');
  });
});
