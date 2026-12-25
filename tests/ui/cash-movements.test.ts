import type { PullResponse } from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Operation } from '../../apps/web/src/sync/index.ts';
import { FakeApi, pairingCode } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';

const CASHIER_ID = '00000000-0000-4000-8000-000000000012';
const CASHIER_PIN = '7316';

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
  api.staff.push({ id: CASHIER_ID, name: 'ฝน', role: 'cashier', pin: CASHIER_PIN });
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
const pieces = (name: string) => page.getByLabel(`จำนวน ${name} บาท`, { exact: true });
const amount = () => page.getByLabel('จำนวนเงิน', { exact: true });
const shot = (name: string) =>
  page.screenshot({ path: `test-results/ui/cash-${name}.png`, fullPage: true });
const main = () => page.getByRole('main').innerText();
/** ชุดทดสอบแตะเร็วกว่าคน การแตะที่เดิมทันทีหลังจอเปลี่ยนจึงถูกนับเป็นการแตะซ้ำ */
const pauseTaps = () => page.waitForTimeout(500);

/** ใช้ข้อความ เพราะ Vitest แปลงคำสั่ง import ในฟังก์ชันให้เบราว์เซอร์อ่านไม่ได้ */
function run<T>(code: string): Promise<T> {
  return page.evaluate(`(async () => {
    const { deviceStore } = await import('/src/account/device-store.ts');
    const sync = await import('/src/sync/index.ts');
    const data = await import('/src/storage-test-data.ts');
    const { shopData } = await import('/src/sale-test-data.ts');
    const database = await deviceStore.database();
    ${code}
  })()`);
}
const operations = (type: string) =>
  run<Operation[]>(
    `return (await database.operations.toArray()).filter((row) => row.type === '${type}');`,
  );
const setOnline = async (online: boolean) => {
  api.online = online;
  await context.setOffline(!online);
};

async function enter() {
  await button(/^ฝน/).click();
  for (const digit of CASHIER_PIN) await button(digit).click();
  await button('ขาย').waitFor();
}
/** จับคู่ รับข้อมูลร้าน และเปิดกะด้วยเงินทอน 1,000 บาทจากหน้าจอจริง */
async function openShop() {
  await page.goto(web.origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await page.getByLabel('รหัสจับคู่ 8 หลัก', { exact: true }).fill(pairingCode);
  await button('จับคู่เครื่อง').click();
  await button(/^ฝน/).waitFor();
  const shop = await run<PullResponse>(`return shopData('vat', data.testId(1, 1), 0);`);
  const staff = api.staff.map(({ id, name, role }) => {
    return { id, name, role, pinHash: 'ไม่ใช้', rev: 1, archivedAt: null };
  });
  api.shopData = { ...shop, staff };
  expect(await run('return sync.syncNow();')).toBe(true);
  await enter();
  await heading('เปิดกะ').waitFor();
  await pauseTaps();
  for (const digit of ['1', '0', '00']) await button(digit).click();
  await button('เปิดกะและเริ่มขาย').click();
  await page.getByRole('textbox', { name: 'ค้นหาสินค้า' }).waitFor();
  await pauseTaps();
}
async function openForm() {
  await pauseTaps();
  await button('บันทึกเงินเข้า-ออก').click();
  await heading('เงินเข้า-ออก').waitFor();
}
/** กรอกและบันทึกจากหน้าจอ แล้วรอกลับหน้ากะ */
async function record(way: 'เอาเงินออก' | 'ใส่เงินเข้า', baht: string, reason: string) {
  await openForm();
  await button(way).click();
  await amount().fill(baht);
  await button(reason).click();
  await pauseTaps();
  await button(/^บันทึกเงิน(ออก|เข้า) /).click();
  await page.getByText(/^บันทึกเงิน(ออก|เข้า) .* แล้ว$/).waitFor();
}
async function count(entries: Record<string, number>) {
  for (const [name, value] of Object.entries(entries)) await pieces(name).fill(String(value));
  await pauseTaps();
  await button('ยืนยันยอดที่นับ').click();
  await heading('ผลการนับ').waitFor();
}
const closeButton = () => page.getByRole('main').getByRole('button', { name: 'ปิดกะ' });

describe.each([true, false])('เงินเข้า-ออก (มีเน็ต: %s)', (online) => {
  it('บันทึกแล้วรวมในยอดที่ควรมี ไม่บอกใบ้ก่อนนับ และสรุปแสดงทุกรายการ', async () => {
    await openShop();
    await setOnline(online);
    await button('กะ').click();
    await pieces('ธนบัตร 1,000').fill('1');
    await record('ใส่เงินเข้า', '500', 'เติมเงินทอน');
    // มากกว่าที่ควรมี ก็ไม่เตือน
    await record('เอาเงินออก', '2,000', 'ซื้อของ');
    await record('ใส่เงินเข้า', '1800', 'แก้รายการที่ผิด');
    // จำนวนที่นับค้างไว้ยังอยู่
    expect(await pieces('ธนบัตร 1,000').inputValue()).toBe('1');
    const beforeConfirm = await main();
    expect(beforeConfirm).toMatch(/เงินออก: ซื้อของ[\s\S]*โดย ฝน[\s\S]*\u22122,000\.00/);
    for (const secret of ['1,300', '\u2212500', '2,300', 'ควรมี ', 'บันทึกหลังเห็นผลการนับ']) {
      expect(beforeConfirm).not.toContain(secret);
    }
    // ควรมี 1,000 + 500 - 2,000 + 1,800 = 1,300 แต่ลืมบันทึกเงินออก 85.50
    await count({ 'ธนบัตร 100': 2, 'เหรียญ 10': 1, 'เหรียญ 2': 2, 'เหรียญ 0.50': 1 });
    expect(await main()).toMatch(
      /เงินเข้า\s+2,300\.00\s+เงินออก\s+\u22122,000\.00\s+ควรมี\s+1,300\.00\s+นับได้\s+1,214\.50/,
    );
    await button('ลืมบันทึกเงินออก').click();
    await page.getByText('กดนับใหม่แล้วบันทึกเงินออกก่อนปิดกะ').waitFor();
    await pauseTaps();
    await button('นับใหม่').click();
    await openForm();
    await amount().fill('85.50');
    await button('อื่น ๆ').click();
    await page.getByLabel('บอกเหตุผล').fill(' ค่าส่งของ ');
    await pauseTaps();
    await button('บันทึกเงินออก 85.50').click();
    await page.getByText('บันทึกหลังเห็นผลการนับ').waitFor();
    await pauseTaps();
    await button('ยืนยันยอดที่นับ').click();
    await page.getByText('ครบพอดี').waitFor();
    await pauseTaps();
    await closeButton().click();
    await heading('ปิดกะแล้ว').waitFor();

    const text = await main();
    expect(text).toContain('เงินเข้า-ออก 4 รายการ');
    expect(text).toMatch(
      /เงินออก: อื่น ๆ \(ค่าส่งของ\)[\s\S]*โดย ฝน[\s\S]*บันทึกหลังเห็นผลการนับ[\s\S]*\u221285\.50/,
    );
    expect(text).toContain('ไม่มีการใช้ PIN เจ้าของ');
    const saved = await operations('cash.move');
    expect(saved.map(({ payload }) => payload)).toMatchObject([
      { kind: 'pay_in', amountSatang: 50_000, reason: 'add_change', afterCount: false },
      { kind: 'pay_out', amountSatang: 200_000, reason: 'purchase', afterCount: false },
      { kind: 'pay_in', amountSatang: 180_000, reason: 'correction', afterCount: false },
      { kind: 'pay_out', amountSatang: 8550, reason: 'other', note: 'ค่าส่งของ', afterCount: true },
    ]);
    const [closing] = await operations('shift.close');
    expect(closing?.payload).toMatchObject({
      expectedSatang: 121_450,
      countTimes: 2,
      firstExpectedSatang: 130_000,
    });
    // เปิดแอปใหม่แล้วยังอยู่ และส่งขึ้นเซิร์ฟเวอร์ครบ
    await setOnline(true);
    await page.reload();
    await enter();
    await button('กะ').click();
    await page.getByText('เงินเข้า-ออก 4 รายการ').waitFor();
    expect(await run('return sync.syncNow();')).toBe(true);
    for (const { opId } of saved) expect(api.received.has(opId)).toBe(true);
  });
});

it('มีบิลที่พักและบิลที่ทำอยู่ก็บันทึกได้ และบิลไม่เปลี่ยน', async () => {
  await openShop();
  const product = (name: string) =>
    page.getByRole('region', { name: 'สินค้า' }).getByRole('button', { name });
  await product('โซดา').click();
  await button('พักบิล').click();
  await button('พักไว้ 1 บิล เปิดดู').waitFor();
  await product('ปลาเส้น').click();
  await button('รับเงิน 10.00').waitFor();
  await button('กะ').click();
  await heading('ยังปิดกะไม่ได้').waitFor();
  await record('เอาเงินออก', '200', 'เจ้าของเบิก');
  await heading('ยังปิดกะไม่ได้').waitFor();
  await page.getByText('เงินออก: เจ้าของเบิก').waitFor();
  await button('ขาย').click();
  await button('รับเงิน 10.00').waitFor();
  await button('พักไว้ 1 บิล เปิดดู').waitFor();
});

it('ไม่ใส่จำนวน ไม่เลือกเหตุผล หรือไม่พิมพ์เหตุผลอื่น บันทึกไม่ได้ และเครื่องสแกนไม่ลงช่อง', async () => {
  await openShop();
  await button('กะ').click();
  await openForm();
  const save = async (name: string) => {
    await pauseTaps();
    await button(name).click();
  };
  await save('บันทึกเงินออก');
  await page.getByText('ใส่จำนวนเงินมากกว่า 0').waitFor();
  await page.getByText('เลือกเหตุผลก่อนบันทึก').waitFor();
  for (const wrong of ['0', '-5', '1.234', '1000000.01', 'ร้อย']) {
    await amount().fill(wrong);
    await save('บันทึกเงินออก');
    await page.getByText('ใส่จำนวนเงินมากกว่า 0').waitFor();
  }
  await amount().fill('12');
  await amount().focus();
  await page.keyboard.type('8850000000013');
  await page.keyboard.press('Enter');
  await expect.poll(() => amount().inputValue()).toBe('12');
  await button('ค่าจ้าง').click();
  // เปลี่ยนทางแล้วต้องเลือกเหตุผลใหม่
  await button('ใส่เงินเข้า').click();
  await save('บันทึกเงินเข้า 12.00');
  await page.getByText('เลือกเหตุผลก่อนบันทึก').waitFor();
  await button('อื่น ๆ').click();
  await page.getByLabel('บอกเหตุผล').fill('   ');
  await save('บันทึกเงินเข้า 12.00');
  await page.getByText('พิมพ์เหตุผล เช่น ค่าส่งของ').waitFor();
  expect(await operations('cash.move')).toEqual([]);
});

describe('บันทึกไม่แน่นอน', () => {
  /** ล้มก่อนเขียน หรือเขียนสำเร็จแล้วแต่เบราว์เซอร์บอกว่าล้ม */
  const breakOnce = (kind: 'before' | 'after') =>
    page.evaluate((mode) => {
      const store = IDBObjectStore.prototype;
      const { put, add } = store;
      const fault = (original: typeof add) =>
        function (this: IDBObjectStore, ...args: Parameters<typeof add>) {
          Object.assign(store, { put, add });
          if (mode === 'before') throw new DOMException('', 'QuotaExceededError');
          const { transaction } = this;
          transaction.oncomplete = () => {
            Object.assign(globalThis, { hasLostReply: true });
            transaction.onabort?.(new Event('abort'));
          };
          return original.apply(this, args);
        };
      Object.assign(store, { put: fault(put), add: fault(add) });
    }, kind);
  const fillForm = async () => {
    await openShop();
    await button('กะ').click();
    await openForm();
    await amount().fill('200');
    await button('ซื้อของ').click();
    await pauseTaps();
  };

  it('ล้มแล้วบอกว่ายังไม่ได้บันทึก สิ่งที่กรอกยังอยู่ แตะรัว ๆ ได้รายการเดียว', async () => {
    await fillForm();
    await breakOnce('before');
    await button('บันทึกเงินออก 200.00').click();
    await page.getByText('ยังไม่ได้บันทึกเงินเข้า-ออก').waitFor();
    expect(await operations('cash.move')).toEqual([]);
    expect(await amount().inputValue()).toBe('200');
    await button('บันทึกเงินออก 200.00').dblclick();
    await page.getByText('บันทึกเงินออก 200.00 แล้ว').waitFor();
    expect(await operations('cash.move')).toHaveLength(1);
  });

  it('บันทึกแล้วแต่ได้คำตอบว่าล้ม แสดงว่าบันทึกแล้ว', async () => {
    await fillForm();
    await breakOnce('after');
    await button('บันทึกเงินออก 200.00').click();
    await page.getByText('บันทึกเงินออก 200.00 แล้ว').waitFor();
    expect(await page.evaluate('hasLostReply')).toBe(true);
    expect(await operations('cash.move')).toHaveLength(1);
  });

  it.each(['กดบันทึกซ้ำ', 'กดกลับ'])('ตรวจในเครื่องไม่ได้ ล็อกสิ่งที่กรอก แล้ว%s ได้รายการเดียว', async (next) => {
    await fillForm();
    await breakOnce('after');
    // หลังการเขียนจบ การค้นด้วยรหัสงานเพื่อตรวจล้มจนกว่าจะซ่อม
    await page.evaluate(() => {
      const index = IDBIndex.prototype;
      const { get, getAll, openCursor } = index;
      const broken = <T extends (...args: never[]) => unknown>(original: T) =>
        function (this: IDBIndex, ...args: Parameters<T>) {
          if ('hasLostReply' in globalThis) throw new DOMException('', 'UnknownError');
          return Reflect.apply(original, this, args);
        };
      Object.assign(index, {
        get: broken(get),
        getAll: broken(getAll),
        openCursor: broken(openCursor),
      });
      Object.assign(globalThis, {
        repairReading: () => Object.assign(index, { get, getAll, openCursor }),
      });
    });
    await button('บันทึกเงินออก 200.00').click();
    await page.getByText('ยังไม่แน่ใจว่าบันทึกแล้วหรือยัง').waitFor();
    expect(await amount().isDisabled()).toBe(true);
    if (next === 'กดกลับ') {
      // ยังอ่านไม่ได้ จึงยังออกไม่ได้
      await button('กลับ').click();
      await page.getByText('กดกลับหรือบันทึกอีกครั้งเพื่อตรวจ').waitFor();
    }
    await page.evaluate(() =>
      (globalThis as unknown as { repairReading: () => void }).repairReading(),
    );
    await pauseTaps();
    await button(next === 'กดกลับ' ? 'กลับ' : 'บันทึกเงินออก 200.00').click();
    await page.getByText('บันทึกเงินออก 200.00 แล้ว').waitFor();
    await page.getByText('เงินออก: ซื้อของ').waitFor();
    expect(await operations('cash.move')).toHaveLength(1);
  });
});

it('จอเล็กตัวหนังสือใหญ่ บันทึกแล้วเห็นข้อความยืนยันโดยไม่ต้องเลื่อน', async () => {
  await openShop();
  await page.setViewportSize({ width: 360, height: 640 });
  await page.evaluate(() => {
    document.documentElement.dataset.textSize = 'large';
  });
  await button('กะ').click();
  await openForm();
  await pauseTaps();
  await amount().fill('200');
  await button('อื่น ๆ').click();
  await page.getByLabel('บอกเหตุผล').fill('ค่าส่งของ');
  await pauseTaps();
  await button('บันทึกเงินออก 200.00').click();
  const message = page.getByText('บันทึกเงินออก 200.00 แล้ว');
  await message.waitFor();
  await expect.poll(() => page.evaluate('scrollY')).toBe(0);
  const box = await message.boundingBox();
  expect(box && box.y >= 0 && box.y + box.height <= 640).toBe(true);
});

it('รายการในเครื่องที่อ่านไม่ได้ ไม่แสดงยอดที่ควรมี', async () => {
  await openShop();
  await run(`await sync.recordOperations(database, [{
    opId: crypto.randomUUID(), type: 'cash.move', entityId: crypto.randomUUID(),
    occurredAt: new Date().toISOString(), payload: { kind: 'pay_out' },
  }]);`);
  await button('กะ').click();
  await page.getByText('ยังแสดงรายการไม่ได้').waitFor();
  await button('อ่านรายการอีกครั้ง').waitFor();
  expect(await page.getByText('ยังไม่มีรายการ').count()).toBe(0);
  await pieces('ธนบัตร 1,000').fill('1');
  await pauseTaps();
  await button('ยืนยันยอดที่นับ').click();
  await page.getByText('อ่านบิลหรือเงินเข้า-ออกบางรายการในเครื่องไม่ได้').waitFor();
  expect(await page.getByText('ควรมี', { exact: true }).count()).toBe(0);
});

describe.each([360, 600, 960, 1280])('จอกว้าง %i px', (width) => {
  it.each(['normal', 'large'])('ไม่ล้นและใช้ได้ทุกคน (ตัวหนังสือ %s)', async (size) => {
    await openShop();
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate((value) => {
      document.documentElement.dataset.textSize = value;
    }, size);
    await run(`const shift = await sync.readShift(database);
      for (let index = 0; index < 5; index += 1) {
        await sync.recordCashMovement(database, {
          opId: crypto.randomUUID(), movementId: crypto.randomUUID(), shiftId: shift.id,
          staffId: '${CASHIER_ID}', occurredAt: new Date().toISOString(),
          kind: index % 2 ? 'pay_in' : 'pay_out', amountSatang: 100_000_000,
          reason: 'other', note: 'ก'.repeat(200),
        });
      }`);
    await button('กะ').click();
    await button('ดูอีก 2 รายการ').click();
    await expectAccessible(page);
    await shot(`list-${width}-${size}`);
    await openForm();
    await button('อื่น ๆ').click();
    await pauseTaps();
    await button('บันทึกเงินออก').click();
    await page.getByText('ใส่จำนวนเงินมากกว่า 0').waitFor();
    await expectAccessible(page);
    await shot(`form-${width}-${size}`);
    await button('กลับ').click();
    await count({ 'ธนบัตร 1,000': 1 });
    await expectAccessible(page);
    await shot(`result-${width}-${size}`);
    await pauseTaps();
    await closeButton().click();
    await heading('ปิดกะแล้ว').waitFor();
    await expectAccessible(page);
    await shot(`closed-${width}-${size}`);
  });
});
