import { auditAppendSchema } from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Cart, HeldBill } from '../../apps/web/src/sync/index.ts';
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
const tile = (name: string) =>
  page.getByRole('region', { name: 'สินค้า' }).getByRole('button', { name });
const pay = (total: string) => button(`รับเงิน ${total}`);
const bar = (count: number) => button(`พักไว้ ${count} บิล เปิดดู`);
const list = () => page.getByRole('dialog', { name: /^บิลที่พักไว้ / });
const recall = (total: string) =>
  list()
    .getByRole('button', { name: `ยอด ${total}` })
    .first();
const bin = (total: string) =>
  list().getByRole('button', { name: new RegExp(`^ลบบิลที่พักเมื่อ .* ยอด ${total}$`) });
const discardDialog = () => page.getByRole('dialog', { name: 'ลบบิลที่พักไว้นี้ไหม' });
const dialogs = () => page.getByRole('dialog');
/** ชุดทดสอบแตะเร็วกว่าคน การแตะที่เดิมทันทีหลังจอเปลี่ยนจึงถูกนับเป็นการแตะซ้ำ */
const pauseTaps = () => page.waitForTimeout(500);

/** ใช้ข้อความ เพราะ Vitest แปลงคำสั่ง import ในฟังก์ชันให้เบราว์เซอร์อ่านไม่ได้ */
function run<T>(code: string): Promise<T> {
  return page.evaluate(`(async () => {
    const { deviceStore } = await import('/src/account/device-store.ts');
    const sync = await import('/src/sync/index.ts');
    const data = await import('/src/storage-test-data.ts');
    const { shopData, skipOpenShift } = await import('/src/sale-test-data.ts');
    const database = await deviceStore.database();
    ${code}
  })()`);
}
const saved = () =>
  run<{ cart: Cart; held: HeldBill[] }>(
    'return { cart: await sync.readCart(database), held: await sync.readHeldBills(database) };',
  );
type Pending = { type: string; entityId: string; occurredAt: string; payload: unknown };
const pending = () => run<Pending[]>('return sync.readPending(database, 100);');

async function typePin(pin: string) {
  for (const digit of pin) await button(digit).click();
}
async function enter() {
  await button(/^ฝน/).click();
  await typePin(CASHIER_PIN);
}
async function openSale(scenario = 'vat') {
  await page.goto(web.origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await page.getByLabel('รหัสจับคู่ 8 หลัก', { exact: true }).fill(pairingCode);
  await button('จับคู่เครื่อง').click();
  await button(/^ฝน/).waitFor();
  await run('await skipOpenShift(database);');
  api.shopData = await run(`return shopData('${scenario}', data.testId(1, 1), 0);`);
  expect(await run('return sync.syncNow();')).toBe(true);
  await enter();
  await page.getByRole('textbox', { name: 'ค้นหาสินค้า' }).waitFor();
}
const setOnline = async (online: boolean) => {
  api.online = online;
  await context.setOffline(!online);
};
const breakSaving = () =>
  page.evaluate(() => {
    const { put } = IDBObjectStore.prototype;
    Object.assign(globalThis, {
      repairSaving: () => Object.assign(IDBObjectStore.prototype, { put }),
    });
    IDBObjectStore.prototype.put = () => {
      throw new DOMException('', 'QuotaExceededError');
    };
  });
const repairSaving = () =>
  page.evaluate(() => void (globalThis as unknown as { repairSaving(): void }).repairSaving());
/** พักโดยไม่ผ่านจอ `totals` คือยอดเป็นบาทของแต่ละใบ */
const seed = (totals: number[], heldAt = new Date().toISOString()) =>
  run(`for (const [index, baht] of ${JSON.stringify(totals)}.entries()) {
    const line = { ...data.testCartLine(1), unitPriceSatang: baht * 100 };
    await sync.holdBill(database, {
      ...sync.EMPTY_CART, lines: [line], id: data.testId(20, index), heldAt: '${heldAt}',
    });
  }`);

async function holdOne(name: string, total: string) {
  await tile(name).click();
  await pay(total).waitFor();
  await button('พักบิล').click();
  await page.getByText(`พักบิล ${total} แล้ว`).filter({ visible: true }).waitFor();
  await pauseTaps();
}

describe.each([true, false])('พักและเรียกกลับ (มีเน็ต: %s)', (online) => {
  it('ได้บิลเดิมทุกช่องหลังปิดแอป และย้อนกลับได้', async () => {
    await openSale('cafe');
    await setOnline(online);
    await tile('ลาเต้เย็น').click();
    await button(/^ใหญ่/).click();
    await button(/^ใส่บิล/).click();
    await pauseTaps();
    await tile('คุกกี้').click();
    await button('กินที่ร้าน')
      .or(page.getByRole('radio', { name: 'กินที่ร้าน' }))
      .first()
      .click();
    await button('ลดราคา คุกกี้').click();
    await button('5 %').click();
    await button(/^ลด .* เหลือ/).click();
    await pauseTaps();
    await pay('98.75').waitFor();
    const before = await saved();
    expect(before.cart.lines).toHaveLength(2);

    await button('พักบิล').click();
    await bar(1).waitFor();
    await page.getByText('บิลยังว่าง').waitFor();
    expect((await saved()).held).toMatchObject([before.cart]);
    await pauseTaps();
    await button('ย้อนกลับ').click();
    await pay('98.75').waitFor();
    expect(await saved()).toEqual(before);

    await pauseTaps();
    await button('พักบิล').click();
    await bar(1).waitFor();
    // เริ่มบิลใหม่แล้วปุ่มย้อนกลับหายไป
    await tile('คุกกี้').click();
    await button('ย้อนกลับ').waitFor({ state: 'detached' });
    await button('ลบ คุกกี้').click();
    await expect.poll(async () => (await saved()).cart.lines.length).toBe(0);
    await setOnline(true);
    await page.reload();
    await enter();
    // หน้าทดสอบโหลดตัวช่วยจากเซิร์ฟเวอร์ จึงต้องโหลดก่อนตัดเน็ต
    await saved();
    await setOnline(online);
    await bar(1).click();
    await recall('98.75').click();
    await pay('98.75').waitFor();
    await bar(1).waitFor({ state: 'detached' });
    expect(await saved()).toEqual(before);
    expect(await pending()).toEqual([]);
  });

  it('เรียกขณะมีบิลทำอยู่ บิลนั้นถูกพักแทน', async () => {
    await openSale();
    await setOnline(online);
    await holdOne('โซดา', '12.00');
    await tile('ปลาเส้น').click();
    await bar(1).click();
    await page.getByText('บิลที่ทำอยู่จะถูกพักไว้แทน ไม่หาย').waitFor();
    await recall('12.00').click();
    await pay('12.00').waitFor();
    const { cart, held } = await saved();
    expect(cart.lines.map(({ name }) => name)).toEqual(['โซดา']);
    expect(held.map(({ lines }) => lines.map(({ name }) => name))).toEqual([['ปลาเส้น']]);
  });

  it('ลบต้องยืนยัน แล้วได้งานประวัติหนึ่งงานที่ตรงกับจอ', async () => {
    await openSale();
    await setOnline(online);
    if (online) api.overrides.set('POST /v1/sync/push', FakeApi.refuse(500, 'internal', ''));
    await holdOne('โซดา', '12.00');
    await holdOne('ปลาเส้น', '10.00');
    await bar(2).click();
    await bin('12.00').click();
    await discardDialog().getByText('1 รายการ').waitFor();
    await button('เก็บไว้').click();
    await list().waitFor();
    expect((await saved()).held).toHaveLength(2);
    await pauseTaps();

    const [first] = (await saved()).held;
    await bin('12.00').click();
    await button('ลบบิล').dblclick();
    await list().getByText('10.00').waitFor();
    await expect.poll(() => bin('12.00').count()).toBe(0);
    expect((await saved()).held).toHaveLength(1);
    const operations = await pending();
    expect(operations).toMatchObject([{ type: 'audit.append', entityId: first?.id }]);
    expect(auditAppendSchema.parse(operations[0]?.payload)).toEqual({
      action: 'held_bill.discard',
      staffId: CASHIER_ID,
      itemCount: 1,
      totalSatang: 1200,
    });
  });
});

describe('ส่วนลดที่เจ้าของอนุมัติ', () => {
  const missing = () => page.getByText('ต้องให้เจ้าของอนุมัติส่วนลดก่อนรับเงิน');

  it('เรียกกลับโดยไม่แก้ไม่ต้องใส่ PIN อีก แก้แล้วต้องใส่', async () => {
    await openSale();
    await tile('ชาเขียวขวด').click();
    await button('ส่วนลด').click();
    await button('20 %').click();
    await button(/^ลด .* เหลือ/).click();
    const pinDialog = page.getByRole('dialog', { name: 'ให้เจ้าของใส่ PIN' });
    await pinDialog.waitFor();
    await pauseTaps();
    for (const digit of OWNER_PIN) {
      await pinDialog.getByRole('button', { name: digit, exact: true }).click();
    }
    await pay('16.00').waitFor();
    await expect.poll(() => dialogs().count()).toBe(0);
    await pauseTaps();
    await button('พักบิล').click();
    await bar(1).click();
    await recall('16.00').click();
    await pay('16.00').waitFor();
    expect(await missing().count()).toBe(0);
    await pauseTaps();
    await tile('โซดา').click();
    await missing().waitFor();
  });
});

describe('แตะรัว', () => {
  const tapAt = async (target: ReturnType<typeof button>, times = 8) => {
    const box = await target.boundingBox();
    if (!box) throw new Error('ไม่เห็นปุ่ม');
    for (let count = 0; count < times; count += 1) {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(60);
    }
  };

  it.each([360, 1280])('จอ %i px พัก เรียก และลบได้ผลครั้งเดียว ไม่ไปโดนสิ่งที่ขึ้นมาแทน', async (width) => {
    await page.setViewportSize({ width, height: 800 });
    await openSale();
    await seed([31, 32]);
    await tile('โซดา').click();
    if (width < 960) await button(/^ดูบิล/).click();
    await tapAt(button('พักบิล'));
    await bar(3).waitFor();
    let now = await saved();
    expect([now.cart.lines.length, now.held.length]).toEqual([0, 3]);
    expect(await dialogs().count()).toBe(0);
    await pauseTaps();

    await bar(3).click();
    await tapAt(bin('32.00'), 1);
    await tapAt(button('ลบบิล'));
    await list().waitFor();
    now = await saved();
    expect(now.held).toHaveLength(2);
    expect(await discardDialog().count()).toBe(0);
    await pauseTaps();

    await tapAt(recall('31.00'));
    await expect.poll(() => dialogs().count()).toBe(0);
    now = await saved();
    expect(now.cart.lines).toMatchObject([{ unitPriceSatang: 3100, qtyMilli: 1000 }]);
    expect(now.held).toHaveLength(1);
  });

  it('แตะย้อนกลับซ้ำหลังพัก บิลไม่ถูกพักอีก', async () => {
    await openSale();
    await holdOne('โซดา', '12.00');
    await tapAt(button('ย้อนกลับ'), 2);
    await pay('12.00').waitFor();
    await pauseTaps();
    const { cart, held } = await saved();
    expect([cart.lines.length, held.length]).toEqual([1, 0]);
  });

  it('แตะแถบบิลที่พักซ้ำตรงที่ปุ่มปิดขึ้นมา หน้าต่างยังเปิดอยู่', async () => {
    // ความสูงนี้ทำให้ปุ่มปิดหน้าต่างอยู่ตรงแถบพอดี
    await page.setViewportSize({ width: 360, height: 972 });
    await openSale();
    await seed([31, 32]);
    const barBox = await bar(2).boundingBox();
    await bar(2).click();
    const close = await list().getByRole('button', { name: 'ปิด', exact: true }).boundingBox();
    if (!barBox || !close) throw new Error('ไม่เห็นแถบหรือปุ่มปิด');
    const x = close.x + close.width / 2;
    const y = barBox.y + barBox.height / 2;
    expect(y).toBeGreaterThan(close.y);
    expect(y).toBeLessThan(close.y + close.height);
    await page.keyboard.press('Escape');
    await pauseTaps();
    for (let tap = 0; tap < 2; tap += 1) {
      await page.mouse.click(x, y);
      await page.waitForTimeout(150);
    }
    expect(await list().count()).toBe(1);
  });

  it('แตะสินค้าหรือรับเงินระหว่างที่ยังพักไม่เสร็จ ไม่มีผล', async () => {
    await openSale();
    await tile('โซดา').click();
    await pay('12.00').waitFor();
    // ถือ transaction ไว้ให้การพักรอ
    await run(`
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      globalThis.release = release;
      const opened = await new Promise((resolve) => {
        const request = indexedDB.open(database.name);
        request.onsuccess = () => resolve(request.result);
      });
      const store = opened.transaction('state', 'readwrite').objectStore('state');
      let done = false;
      held.then(() => { done = true; });
      const spin = () => { if (!done) store.get('x').onsuccess = spin; else opened.close(); };
      spin();`);
    await button('พักบิล').click();
    await tile('ปลาเส้น').click();
    await pay('12.00').click({ force: true });
    await page.evaluate(() => (globalThis as unknown as { release(): void }).release());
    await bar(1).waitFor();
    expect(await page.getByRole('region', { name: 'รับเงิน', exact: true }).count()).toBe(0);
    const { cart, held } = await saved();
    expect(cart.lines).toEqual([]);
    expect(held.map(({ lines }) => lines.map(({ name }) => name))).toEqual([['โซดา']]);
  });
});

describe('บันทึกไม่ได้', () => {
  it('พักไม่ได้แล้วบิลอยู่ครบ ลองใหม่ได้บิลเดียว', async () => {
    await openSale();
    await tile('โซดา').click();
    await pay('12.00').waitFor();
    await breakSaving();
    await button('พักบิล').click();
    const failed = page.getByRole('dialog', { name: 'ยังไม่ได้พักบิล' });
    await failed.getByText('พื้นที่ในเครื่องเต็ม').waitFor();
    // สแกนระหว่างนี้ไม่ใส่บิล
    await page.keyboard.type('012345678905');
    await repairSaving();
    await failed.getByRole('button', { name: 'ลองใหม่' }).click();
    await bar(1).waitFor();
    await expect.poll(() => dialogs().count()).toBe(0);
    const { cart, held } = await saved();
    expect([cart.lines.length, held.length]).toEqual([0, 1]);
    expect(held[0]?.lines).toMatchObject([{ qtyMilli: 1000 }]);
  });

  it('การเก็บบิลที่รอลองซ้ำ ไม่เขียนบิลที่พักแล้วกลับมา', async () => {
    await page.clock.install();
    await openSale();
    await breakSaving();
    await tile('โซดา').click();
    await page.getByText('ถ้าปิดแอปตอนนี้รายการจะหาย').filter({ visible: true }).waitFor();
    await repairSaving();
    await button('พักบิล').click();
    await bar(1).waitFor();
    await page.clock.runFor(30_000);
    const { cart, held } = await saved();
    expect([cart.lines.length, held.length]).toEqual([0, 1]);
  });

  /** บันทึกครบแล้วแต่เบราว์เซอร์บอกว่าล้มหนึ่งครั้ง `blockReads` คืออ่านเพื่อตรวจก็ไม่ได้ จนกว่าจะเรียก `repairReply` */
  const loseReply = (blockReads: boolean, row = 'heldBills') =>
    page.evaluate(
      ([isBlocked, key]) => {
        const store = IDBObjectStore.prototype;
        const { put, get } = store;
        Object.assign(globalThis, {
          lostReplies: 0,
          repairReply: () => Object.assign(store, { put, get }),
        });
        store.put = function (this: IDBObjectStore, ...args) {
          const { transaction } = this;
          if ((args[0] as { key?: string }).key === key) {
            store.put = put;
            // Dexie ฟังผลทางนี้ ตัวดักใน addEventListener ทำงานหลัง จึงใช้ไม่ได้
            transaction.oncomplete = () => {
              Object.assign(globalThis, { lostReplies: 1 });
              if (isBlocked) {
                store.get = () => {
                  throw new DOMException('', 'UnknownError');
                };
              }
              transaction.onabort?.(new Event('abort'));
            };
          }
          return put.apply(this, args);
        };
      },
      [blockReads, row] as const,
    );
  /** ตรวจด้วยว่าคำตอบหายจริง ไม่ใช่ผ่านเพราะไม่ได้ทำให้เสีย */
  const repairReply = async () => {
    const lost = await page.evaluate(() => {
      const broken = globalThis as unknown as { lostReplies: number; repairReply(): void };
      broken.repairReply();
      return broken.lostReplies;
    });
    expect(lost).toBe(1);
  };
  const unsure = () => page.getByRole('dialog', { name: 'ยังไม่แน่ใจว่าบันทึกแล้ว' });
  const namesOf = ({ cart, held }: { cart: Cart; held: HeldBill[] }) => ({
    cart: cart.lines.map(({ name }) => name),
    held: held.map(({ lines }) => lines.map(({ name }) => name)),
  });
  /** บิลบนจอเก็บลงเครื่องไม่ได้และรอลองใหม่ */
  const leaveUnsaved = async (name: string) => {
    await breakSaving();
    await tile(name).click();
    await page.getByText('ถ้าปิดแอปตอนนี้รายการจะหาย').filter({ visible: true }).waitFor();
    await repairSaving();
  };

  it('บันทึกสำเร็จแต่ได้คำตอบว่าล้ม จอแสดงผลที่สำเร็จ และแก้ต่อไม่ได้บิลซ้ำ', async () => {
    await openSale();
    await tile('โซดา').click();
    await pay('12.00').waitFor();
    await loseReply(false);
    await button('พักบิล').click();
    await bar(1).waitFor();
    await page.getByText('บิลยังว่าง').waitFor();
    await repairReply();
    expect(await dialogs().count()).toBe(0);
    expect(namesOf(await saved())).toEqual({ cart: [], held: [['โซดา']] });
  });

  it.each([
    ['พัก', 0],
    ['พัก', 30_000],
    ['เรียก', 0],
    ['เรียก', 30_000],
  ])('%sแล้วไม่รู้ผลขณะบิลรอเก็บซ้ำ รอ %i มิลลิวินาทีแล้วลองใหม่ บิลไม่หายไม่ซ้ำ', async (action, wait) => {
    await page.clock.install();
    await openSale();
    if (action === 'เรียก') {
      await tile('ปลาเส้น').click();
      await button('พักบิล').click();
      await bar(1).waitFor();
      await page.clock.runFor(3000);
    }
    await leaveUnsaved('โซดา');
    if (action === 'เรียก') await bar(1).click();
    await loseReply(true);
    if (action === 'เรียก')
      await list()
        .getByRole('button', { name: /^ขายบิลนี้ต่อ/ })
        .click();
    else await button('พักบิล').click();
    await unsure().waitFor();
    await repairReply();
    const expected =
      action === 'เรียก' ? { cart: ['ปลาเส้น'], held: [['โซดา']] } : { cart: [], held: [['โซดา']] };
    await page.clock.runFor(wait);
    expect(namesOf(await saved())).toEqual(expected);
    await unsure().getByRole('button', { name: 'ลองใหม่' }).click();
    await expect.poll(() => dialogs().count()).toBe(0);
    await page.clock.runFor(30_000);
    expect(namesOf(await saved())).toEqual(expected);
    await pay(action === 'เรียก' ? '10.00' : '0.00').waitFor();
    await bar(1).waitFor();
  });

  it('ปิดบิลแล้วไม่รู้ผลขณะบิลรอเก็บซ้ำ บิลที่จ่ายแล้วไม่กลับมา', async () => {
    await page.clock.install();
    await openSale();
    await leaveUnsaved('โซดา');
    await pay('12.00').click();
    await page.clock.runFor(1000);
    await button('พอดี').click();
    await loseReply(true, 'cartPayments');
    await button('ปิดบิล').click();
    await page.getByText('ยังไม่แน่ใจว่าปิดบิลแล้วหรือยัง').waitFor();
    await repairReply();
    await page.clock.runFor(30_000);
    expect(namesOf(await saved())).toEqual({ cart: [], held: [] });
    await button('ตรวจอีกครั้ง').click();
    await page.getByRole('region', { name: 'ปิดบิลแล้ว' }).waitFor();
    await page.clock.runFor(30_000);
    expect(namesOf(await saved())).toEqual({ cart: [], held: [] });
    expect((await pending()).filter(({ type }) => type === 'order.create')).toHaveLength(1);
  });

  it('ไม่รู้ผลแล้วพบว่ายังไม่ได้พัก บิลบนจอกลับมาเก็บลงเครื่องเองต่อ', async () => {
    await page.clock.install();
    await openSale();
    await breakSaving();
    await tile('โซดา').click();
    await page.getByText('ถ้าปิดแอปตอนนี้รายการจะหาย').filter({ visible: true }).waitFor();
    await page.evaluate(() => {
      const { get } = IDBObjectStore.prototype;
      Object.assign(globalThis, {
        repairReads: () => Object.assign(IDBObjectStore.prototype, { get }),
      });
      IDBObjectStore.prototype.get = () => {
        throw new DOMException('', 'UnknownError');
      };
    });
    await button('พักบิล').click();
    await unsure().waitFor();
    await page.evaluate(() => (globalThis as unknown as { repairReads(): void }).repairReads());
    await unsure().getByRole('button', { name: 'ลองใหม่' }).click();
    const failed = page.getByRole('dialog', { name: 'ยังไม่ได้พักบิล' });
    await failed.getByRole('button', { name: 'ปิด', exact: true }).click();
    await repairSaving();
    await page.clock.runFor(30_000);
    await expect.poll(async () => namesOf(await saved())).toEqual({ cart: ['โซดา'], held: [] });
  });

  it('ลบไม่ได้แล้วบิลยังอยู่และไม่มีประวัติ', async () => {
    await openSale();
    await seed([31]);
    await bar(1).click();
    await bin('31.00').click();
    await breakSaving();
    await button('ลบบิล').click();
    await page.getByRole('dialog', { name: 'ยังไม่ได้ลบบิล' }).waitFor();
    await repairSaving();
    expect((await saved()).held).toHaveLength(1);
    expect(await pending()).toEqual([]);
  });

  it('บิลที่อ่านไม่ได้เรียกกลับได้แต่ลบทั้งใบไม่ได้', async () => {
    await openSale();
    await run(`await sync.holdBill(database, {
      ...sync.EMPTY_CART,
      lines: [{ ...data.testCartLine(1), taxCategory: 'unknown' }],
      id: data.testId(20, 1),
      heldAt: new Date().toISOString(),
    });`);
    await bar(1).click();
    expect(await bin('–').getAttribute('aria-disabled')).toBe('true');
    await recall('–').click();
    await page.getByRole('alert').getByText('มีรายการที่แอปรุ่นนี้อ่านไม่ได้').waitFor();
  });
});

it('บิลที่รับเงินบางส่วนแล้วพักหรือสลับไม่ได้ จนลบยอดที่รับ', async () => {
  await openSale();
  await holdOne('ปลาเส้น', '10.00');
  await tile('โซดา').click();
  await pay('12.00').click();
  const payment = page.getByRole('region', { name: 'รับเงิน', exact: true });
  await payment.waitFor();
  await pauseTaps();
  await button('5').click();
  await button('รับ 5.00').click();
  const received = page.getByRole('list', { name: 'ยอดที่รับแล้ว' }).getByRole('listitem');
  await received.waitFor();
  await page.reload();
  await enter();
  await received.waitFor();
  expect(await button('พักบิล').count()).toBe(0);
  expect(await bar(1).count()).toBe(0);
  await button('ลบเงินสด 5.00').click();
  await button('คืนเงินแล้ว ลบยอดนี้').click();
  await expect.poll(() => received.count()).toBe(0);
  await pauseTaps();
  await button('กลับไปที่บิล').click();
  await pauseTaps();
  await button('พักบิล').click();
  await bar(2).waitFor();
  const { cart, held } = await saved();
  expect([cart.lines.length, held.length]).toEqual([0, 2]);
});

it('พักครบ 50 ใบแล้วบอกให้ขายหรือลบก่อน', async () => {
  await openSale();
  await seed(Array.from({ length: 50 }, (_, index) => index + 1));
  await bar(50).waitFor();
  await tile('โซดา').click();
  await button('พักบิล').click();
  await page.getByText('พักได้ไม่เกิน 50 บิล').filter({ visible: true }).waitFor();
  await pay('12.00').waitFor();
});

it('สแกนขณะเปิดรายการเข้าบิลที่ทำอยู่ สแกนขณะยืนยันการลบไม่มีผล', async () => {
  await openSale();
  await seed([31]);
  const scan = async () => {
    await page.keyboard.type('8850000000013');
    await page.keyboard.press('Enter');
  };
  await bar(1).click();
  await bin('31.00').click();
  await discardDialog().waitFor();
  await scan();
  await discardDialog().waitFor();
  expect((await saved()).cart.lines).toEqual([]);
  await button('เก็บไว้').click();
  await list().waitFor();
  await scan();
  await pay('7.00').waitFor();
  expect(await dialogs().count()).toBe(0);
});

it('อีกแท็บขายแทนแล้ว เห็นบิลที่พักครบ และแท็บเดิมหยุด', async () => {
  await openSale();
  await holdOne('โซดา', '12.00');
  const second = await context.newPage();
  second.on('pageerror', (error) => pageErrors.push(error));
  await second.goto(web.origin);
  await second.getByRole('button', { name: /^ฝน/ }).click();
  for (const digit of CASHIER_PIN) {
    await second.getByRole('button', { name: digit, exact: true }).click();
  }
  await second.getByRole('button', { name: 'ใช้แท็บนี้แทน' }).click();
  await second.getByRole('button', { name: 'พักไว้ 1 บิล เปิดดู' }).waitFor();
  await page.getByRole('heading', { name: 'แอปเปิดอยู่ในอีกแท็บ' }).waitFor();
});

it.each([360, 1280])('จอ %i px ครบ 14 วันยังเรียกบิลที่พักมาขายต่อได้', async (width) => {
  await page.setViewportSize({ width, height: 800 });
  await openSale();
  await seed([31]);
  await setOnline(false);
  await run(`const record = await database.readState('sync');
    await database.writeState('sync', { ...record, offlineMs: ${14 * DAY_MS} });`);
  await page.getByRole('heading', { name: 'ต่อเน็ตก่อนเปิดบิลใหม่' }).waitFor();
  await expectAccessible(page);
  await page.screenshot({ path: `test-results/ui/held-lock-${width}.png` });
  await bar(1).click();
  await pauseTaps();
  await recall('31.00').click();
  await page.getByText('ปิดบิลนี้ได้ แต่เปิดบิลใหม่ไม่ได้').waitFor();
  expect((await saved()).cart.lines).toHaveLength(1);
});

it('เครื่องที่ถูกถอด บอกจำนวนบิลที่พักก่อนจับคู่ใหม่', async () => {
  await openSale();
  await seed([31, 32]);
  if (api.me.device) api.me.device.status = 'revoked';
  await page.reload();
  await button('ใส่รหัสจับคู่ใหม่').click();
  await page.getByText('มีบิลที่พักไว้ 2 บิล').waitFor();
  await expectAccessible(page);
});

describe.each([360, 600, 960, 1280])('จอกว้าง %i px', (width) => {
  it.each(['normal', 'large'])('ตัวหนังสือ %s ไม่ล้น จุดกดใหญ่พอ และผ่าน axe', async (size) => {
    await openSale();
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate((value) => {
      document.documentElement.dataset.textSize = value;
      return document.fonts.ready;
    }, size);
    const check = async (name: string) => {
      await expectAccessible(page);
      await page.screenshot({ path: `test-results/ui/held-${width}-${size}-${name}.png` });
    };
    await seed([1234, 56789], '2026-12-01T03:00:00.000Z');
    await tile('ผงซักฟอก').click();
    await tile('โซดา').click();
    if (width < 960) await button(/^ดูบิล/).click();
    await button('ส่วนลด').click();
    await button('10 %').click();
    await button(/^ลด .* เหลือ/).click();
    await expect.poll(() => dialogs().count()).toBe(0);
    await pauseTaps();
    await check('bill');
    await button('พักบิล').click();
    await bar(3).waitFor();
    await check('products');
    await pauseTaps();
    await bar(3).click();
    await check('list');
    await bin('1,234.00').click();
    await check('discard');
  });
});
