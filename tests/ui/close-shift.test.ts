import { type OrderCreate, type PullResponse, shiftCloseSchema } from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Operation } from '../../apps/web/src/sync/index.ts';
import { FakeApi, pairingCode } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';

const CASHIER_ID = '00000000-0000-4000-8000-000000000012';
const CASHIER_PIN = '7316';
const OWNER_PIN = '482915';
const DAY_MS = 86_400_000;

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
const tile = (name: string) =>
  page.getByRole('region', { name: 'สินค้า' }).getByRole('button', { name });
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
  await openShift();
}
async function openShift() {
  await heading('เปิดกะ').waitFor();
  await pauseTaps();
  for (const digit of ['1', '0', '00']) await button(digit).click();
  await button('เปิดกะและเริ่มขาย').click();
  await page.getByRole('textbox', { name: 'ค้นหาสินค้า' }).waitFor();
  await pauseTaps();
}
const setOnline = async (online: boolean) => {
  api.online = online;
  await context.setOffline(!online);
};
type Method = OrderCreate['payments'][number]['method'];
/** ปิดบิลโดยไม่ผ่านจอ `approvedBy` คือลด 50% ที่เจ้าของอนุมัติ */
const sell = (payments: Partial<Record<Method, number>>, approvedBy: string | null = null) =>
  run(`const paidAt = new Date().toISOString();
    const payments = Object.entries(${JSON.stringify(payments)}).map(([method, amountSatang]) => ({
      method, amountSatang, paidAt,
      tenderedSatang: method === 'cash' ? amountSatang + 3000 : null,
    }));
    const totalSatang = payments.reduce((sum, payment) => sum + payment.amountSatang, 0);
    const approvedBy = ${JSON.stringify(approvedBy)};
    const line = {
      ...data.testCartLine(1), unitPriceSatang: approvedBy ? totalSatang * 2 : totalSatang,
    };
    await sync.closeBill(database, {
      opId: crypto.randomUUID(), orderId: crypto.randomUUID(), documentId: crypto.randomUUID(),
      soldAt: paidAt, staffId: '${CASHIER_ID}', payments, totalSatang,
      cart: {
        ...sync.EMPTY_CART, lines: [line],
        discount: approvedBy ? { type: 'percent', bp: 5000 } : null,
      },
      discountApprovedBy: approvedBy,
    });`);

async function goToShift() {
  await button('ปิดกะ').click();
}
async function count(entries: Record<string, number>) {
  await heading('นับเงินในลิ้นชัก').waitFor();
  for (const [name, value] of Object.entries(entries)) await pieces(name).fill(String(value));
  await pauseTaps();
  await button('ยืนยันยอดที่นับ').click();
}
/** ปุ่มเหลืองในหน้า ไม่ใช่แท็บชื่อเดียวกัน */
const closeButton = () => page.getByRole('main').getByRole('button', { name: 'ปิดกะ' });

describe.each([true, false])('ปิดกะ (มีเน็ต: %s)', (online) => {
  it('นับเงิน เห็นส่วนต่างหลังยืนยัน ปิดกะ ดูสรุป แล้วเปิดกะใหม่', async () => {
    await openShop();
    await setOnline(online);
    await sell({ cash: 17_000 });
    await sell({ transfer: 10_000, cash: 7000 });
    const { id: ownerId } = api.staff.find(({ role }) => role === 'owner') ?? {};
    await sell({ card: 5000 }, ownerId);
    await goToShift();

    await heading('นับเงินในลิ้นชัก').waitFor();
    const beforeConfirm = await main();
    for (const secret of ['1,240', '170', '240', 'ขายเงินสด', 'เงินขาด']) {
      expect(beforeConfirm).not.toContain(secret);
    }
    // ควรมี 1,000 + 170 + 70 = 1,240 นับครั้งแรกได้ 1,220
    await count({ 'ธนบัตร 1,000': 1, 'ธนบัตร 100': 2, 'ธนบัตร 20': 1 });
    await heading('ผลการนับ').waitFor();
    expect(await main()).toMatch(/ควรมี\s+1,240\.00\s+นับได้\s+1,220\.00/);
    await page.getByText('\u221220.00').waitFor();
    await pauseTaps();
    await button('นับใหม่').click();
    await pieces('เหรียญ 10').fill('1');
    await pauseTaps();
    await button('ยืนยันยอดที่นับ').click();
    await page.getByText('\u221210.00').waitFor();
    await button('ทอนผิด').click();
    await pauseTaps();
    await closeButton().dblclick();
    await heading('ปิดกะแล้ว').waitFor();

    const [closing, ...others] = await operations('shift.close');
    expect(others).toEqual([]);
    expect(shiftCloseSchema.parse(closing?.payload)).toMatchObject({
      closedBy: CASHIER_ID,
      countedSatang: 123_000,
      expectedSatang: 124_000,
      reason: 'wrong_change',
      countTimes: 2,
      firstCountedSatang: 122_000,
      firstExpectedSatang: 124_000,
    });
    const checkSummary = async () => {
      await heading('ปิดกะแล้ว').waitFor();
      const text = await main();
      expect(text).toMatch(/เงินขาด \(ทอนผิด\)\s+\u221210\.00/);
      expect(text).toContain('ขาย 3 บิล 390.00');
      expect(text).toMatch(/โอน \(คนขายยืนยันเอง\)\s+100\.00/);
      expect(text).toMatch(/บัตร \(คนขายยืนยันเอง\)\s+50\.00/);
      expect(text).toContain('ใช้ PIN เจ้าของ 1 ครั้ง');
      expect(text).toMatch(/ส่วนลดบิล R01A-000003 อนุมัติโดย เจ้าของสมมติ\s+50\.00/);
    };
    await checkSummary();
    // เปิดแอปใหม่แล้วยังดูสรุปได้
    await setOnline(true);
    await page.reload();
    await enter();
    await heading('เปิดกะ').waitFor();
    await goToShift();
    await checkSummary();
    await pauseTaps();
    await button('เปิดกะใหม่').click();
    await openShift();
    await sell({ cash: 1200 });
    const orders = await operations('order.create');
    const opened = await operations('shift.open');
    expect(orders.at(-1)?.payload).toMatchObject({ shiftId: opened[1]?.entityId });
    expect(opened).toHaveLength(2);
  });
});

it('สรุปแสดง PIN เจ้าของที่ใช้ตอนนับสต๊อกใหม่จากหน้าสินค้า ไม่นับการปรับที่ไม่ใช้ PIN', async () => {
  await openShop();
  await setOnline(false);
  await button('สินค้า').click();
  await button(/^โซดา/).click();
  const adjust = async (kind: string, quantity: string) => {
    await button('รับเข้าหรือปรับยอด').click();
    await button(kind).click();
    await page
      .getByRole('dialog', { name: /^ปรับสต๊อก/ })
      .getByRole('textbox')
      .fill(quantity);
    await button(/^บันทึก/).click();
  };
  await adjust('รับเข้า', '5');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await pauseTaps();
  await adjust('นับใหม่', '1200');
  const approval = page.getByRole('dialog', { name: 'ให้เจ้าของใส่ PIN' });
  await approval.waitFor();
  await pauseTaps();
  for (const digit of OWNER_PIN) {
    await approval.getByRole('button', { name: digit, exact: true }).click();
  }
  await expect.poll(async () => (await operations('stock.move')).length).toBe(2);
  await pauseTaps();
  await goToShift();
  await count({ 'ธนบัตร 1,000': 1 });
  await page.getByText('ครบพอดี').waitFor();
  await pauseTaps();
  await closeButton().click();
  await heading('ปิดกะแล้ว').waitFor();
  const text = await main();
  expect(text).toContain('ใช้ PIN เจ้าของ 1 ครั้ง');
  expect(text).toMatch(/นับสต๊อกใหม่ โซดา อนุมัติโดย เจ้าของสมมติ\s+1,200 ชิ้น/);
});

it('เครื่องที่ไม่ได้ต่อเน็ตเกิน 14 วันยังปิดกะได้', async () => {
  await openShop();
  await sell({ cash: 5000 });
  await setOnline(false);
  await run(`const record = await database.readState('sync');
    await database.writeState('sync', { ...record, offlineMs: ${20 * DAY_MS} });`);
  await page.getByText('ต่อเน็ตก่อนเปิดบิลใหม่').waitFor();
  await goToShift();
  await count({ 'ธนบัตร 1,000': 1, 'ธนบัตร 50': 1 });
  await page.getByText('ครบพอดี').waitFor();
  await pauseTaps();
  await closeButton().click();
  await heading('ปิดกะแล้ว').waitFor();
  await setOnline(true);
  expect(await run('return sync.syncNow();')).toBe(true);
  const [closing] = await operations('shift.close');
  expect(api.received.has(closing?.opId ?? '')).toBe(true);
});

it('กะที่เปิดเกิน 30 วันยังคิดยอดครบ แม้บิลส่งไปนานแล้ว และเปิดดูสรุปได้จนเปิดกะใหม่', async () => {
  await openShop();
  await sell({ cash: 5000 });
  expect(await run('return sync.syncNow();')).toBe(true);
  /** ให้ทุกงานเหมือนส่งไปนานแล้ว แล้วสั่งล้าง คืนชนิดงานที่เหลือ */
  const clean = () =>
    run<string[]>(`const { deleteOldSent } = await import('/src/sync/queue.ts');
      await database.operations.toCollection().modify((row) => {
        row.sentAt = Date.now() - 40 * ${DAY_MS};
        delete row.pendingSeq;
      });
      await deleteOldSent(database);
      return (await database.operations.toArray()).map(({ type }) => type);`);
  expect(await clean()).toEqual(['shift.open', 'order.create']);
  await goToShift();
  await count({ 'ธนบัตร 1,000': 1, 'ธนบัตร 50': 1 });
  await page.getByText('ครบพอดี').waitFor();
  await pauseTaps();
  await closeButton().click();
  await heading('ปิดกะแล้ว').waitFor();
  expect(await clean()).toEqual(['shift.open', 'order.create', 'shift.close']);
  await button('สินค้า').click();
  await goToShift();
  await page.getByText('ขาย 1 บิล 50.00').waitFor();
  await pauseTaps();
  await button('เปิดกะใหม่').click();
  await openShift();
  expect(await clean()).toEqual(['shift.open']);
});

describe('บิลที่ยังไม่จบ', () => {
  it('บิลที่พักและบิลที่ทำอยู่กันไว้ก่อน แล้วพาไปหน้าขาย', async () => {
    await openShop();
    await tile('โซดา').click();
    await button('พักบิล').click();
    await button('พักไว้ 1 บิล เปิดดู').waitFor();
    await tile('ปลาเส้น').click();
    await button('รับเงิน 10.00').waitFor();
    await goToShift();
    await heading('ยังปิดกะไม่ได้').waitFor();
    await page.getByText('มีบิลที่พักไว้ 1 บิล').waitFor();
    await page.getByText('มีบิลที่ทำอยู่ 1 รายการ').waitFor();
    await button('ไปหน้าขาย').click();
    await button('รับเงิน 10.00').waitFor();
  });

  it('บิลที่ยังเก็บลงเครื่องไม่สำเร็จไม่ถูกมองข้าม', async () => {
    await openShop();
    await page.evaluate(() => {
      const { put } = IDBObjectStore.prototype;
      Object.assign(globalThis, {
        repairSaving: () => Object.assign(IDBObjectStore.prototype, { put }),
      });
      IDBObjectStore.prototype.put = () => {
        throw new DOMException('', 'QuotaExceededError');
      };
    });
    await tile('โซดา').click();
    await button('รับเงิน 12.00').waitFor();
    await goToShift();
    await page.getByText('อ่านข้อมูลในเครื่องไม่สำเร็จ').waitFor();
    await page.evaluate(() =>
      (globalThis as unknown as { repairSaving: () => void }).repairSaving(),
    );
    await button('ลองใหม่').click();
    await page.getByText('มีบิลที่ทำอยู่ 1 รายการ').waitFor();
  });
});

describe('บันทึกไม่ได้', () => {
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
          Object.assign(globalThis, { hasLostReply: false });
          transaction.oncomplete = () => {
            Object.assign(globalThis, { hasLostReply: true });
            transaction.onabort?.(new Event('abort'));
          };
          return original.apply(this, args);
        };
      Object.assign(store, { put: fault(put), add: fault(add) });
    }, kind);

  it('จำผลครั้งแรกไม่ได้ก็ไม่แสดงยอดที่ควรมี และปิดกะไม่ได้ก็บอกว่ายังไม่ปิด', async () => {
    await openShop();
    await goToShift();
    await heading('นับเงินในลิ้นชัก').waitFor();
    await breakOnce('before');
    await count({ 'ธนบัตร 1,000': 1 });
    await page.getByText('ยังไม่ได้บันทึกยอดที่นับ').waitFor();
    expect(await page.getByText('ควรมี', { exact: true }).count()).toBe(0);
    await button('ยืนยันยอดที่นับ').click();
    await page.getByText('ครบพอดี').waitFor();
    await pauseTaps();
    await breakOnce('before');
    await closeButton().click();
    await page.getByText('ยังไม่ได้ปิดกะ').waitFor();
    expect(await operations('shift.close')).toEqual([]);
    await closeButton().click();
    await heading('ปิดกะแล้ว').waitFor();
    expect(await operations('shift.close')).toMatchObject([{ payload: { countTimes: 1 } }]);
  });

  it('ปิดแล้วแต่ได้คำตอบว่าล้ม แสดงสรุปแทนการบอกว่ายังไม่ปิด', async () => {
    await openShop();
    await goToShift();
    await count({ 'ธนบัตร 1,000': 1 });
    await page.getByText('ครบพอดี').waitFor();
    await pauseTaps();
    await breakOnce('after');
    await closeButton().click();
    await heading('ปิดกะแล้ว').waitFor();
    expect(await page.evaluate('hasLostReply')).toBe(true);
    expect(await operations('shift.close')).toHaveLength(1);
  });
});

it('ยอด 0 ต้องยืนยัน เครื่องสแกนไม่ลงช่อง และช่องรับเฉพาะตัวเลขไม่เกิน 9,999', async () => {
  await openShop();
  await goToShift();
  const field = pieces('ธนบัตร 1,000');
  await field.fill('12');
  await field.focus();
  await page.keyboard.type('8850000000013');
  await page.keyboard.press('Enter');
  await expect.poll(() => field.inputValue()).toBe('12');
  await field.fill('10000');
  expect(await field.inputValue()).toBe('12');
  await field.fill('-1');
  expect(await field.inputValue()).toBe('12');
  await field.fill('');
  await button('ยืนยันยอดที่นับ').click();
  const dialog = page.getByRole('dialog', { name: 'ไม่มีเงินในลิ้นชัก?' });
  await pauseTaps();
  await dialog.getByRole('button', { name: 'กลับไปนับ' }).click();
  await dialog.waitFor({ state: 'detached' });
  await pauseTaps();
  await button('ยืนยันยอดที่นับ').click();
  await dialog.getByRole('button', { name: 'ยืนยันว่าไม่มีเงิน' }).click();
  await page.getByText('\u22121,000.00').waitFor();
});

it('แท็บอื่นขายแทนแล้ว แท็บนี้ปิดกะไม่ได้', async () => {
  await openShop();
  await goToShift();
  await count({ 'ธนบัตร 1,000': 1 });
  await page.getByText('ครบพอดี').waitFor();
  const other = await context.newPage();
  await other.goto(web.origin);
  await other.getByRole('button', { name: /^ฝน/ }).click();
  for (const digit of CASHIER_PIN) {
    await other.getByRole('button', { name: digit, exact: true }).click();
  }
  await other.getByRole('button', { name: 'ใช้แท็บนี้แทน' }).click();
  await other.getByRole('textbox', { name: 'ค้นหาสินค้า' }).waitFor();
  await page.getByText('แอปเปิดอยู่ในอีกแท็บ').waitFor();
  expect(await operations('shift.close')).toEqual([]);
});

it('เครื่องที่ถูกถอดทั้งที่กะยังเปิด เตือนก่อนจับคู่ใหม่', async () => {
  await openShop();
  if (api.me.device) api.me.device.status = 'revoked';
  await page.reload();
  await button('ใส่รหัสจับคู่ใหม่').click();
  await page.getByText('กะในเครื่องนี้ยังไม่ปิด').waitFor();
  await expectAccessible(page);
});

it('งานเปิดกะถูกกักแล้วบิลยังไม่ผ่าน หน้าขายเตือน เปิดกะใหม่แล้วหายเตือน', async () => {
  await openShop();
  await sell({ cash: 5000 });
  expect(await run('return sync.syncNow();')).toBe(true);
  const warning = page.getByText('การเปิดกะนี้ยังตรวจไม่ผ่าน');
  expect(await warning.count()).toBe(0);
  const mark = (type: string, status: string) =>
    run(`await database.operations.filter((row) => row.type === '${type}')
      .modify({ result: { status: '${status}', errorCode: null } });`);
  await mark('shift.open', 'quarantined');
  // บิลผ่านแล้ว แปลว่าเจ้าของรับการเปิดกะแล้ว
  expect(await warning.count()).toBe(0);
  await mark('order.create', 'quarantined');
  await warning.waitFor();
  await goToShift();
  await count({ 'ธนบัตร 1,000': 1, 'ธนบัตร 50': 1 });
  await page.getByText('ครบพอดี').waitFor();
  await pauseTaps();
  await closeButton().click();
  await heading('ปิดกะแล้ว').waitFor();
  await pauseTaps();
  await button('เปิดกะใหม่').click();
  await openShift();
  expect(await warning.count()).toBe(0);
});

describe.each([360, 600, 960, 1280])('จอกว้าง %i px', (width) => {
  it.each(['normal', 'large'])('ไม่ล้นและใช้ได้ทุกคน (ตัวหนังสือ %s)', async (size) => {
    await openShop();
    const { id: ownerId } = api.staff.find(({ role }) => role === 'owner') ?? {};
    await sell({ promptpay: 1_234_500, cash: 98_765_400 }, ownerId);
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate((value) => {
      document.documentElement.dataset.textSize = value;
    }, size);
    await tile('โซดา').click();
    await button(/12\.00$/)
      .filter({ visible: true })
      .first()
      .waitFor();
    await goToShift();
    await heading('ยังปิดกะไม่ได้').waitFor();
    await expectAccessible(page);
    await run(`await database.state.bulkDelete(['heldBills']);
      await sync.saveCart(database, sync.EMPTY_CART);`);
    await button('สินค้า').click();
    await goToShift();
    await heading('นับเงินในลิ้นชัก').waitFor();
    await expectAccessible(page);
    await count({ 'ธนบัตร 1,000': 9999, 'เหรียญ 0.25': 9999 });
    await heading('ผลการนับ').waitFor();
    await expectAccessible(page);
    await button('ลืมบันทึกเงินออก').click();
    await pauseTaps();
    await closeButton().click();
    await heading('ปิดกะแล้ว').waitFor();
    await expectAccessible(page);
  });
});
