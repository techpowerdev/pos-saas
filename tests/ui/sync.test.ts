import { calculateBill, type OrderCreate, shiftOpenSchema } from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncStatus } from '../../apps/web/src/sync/index.ts';
import { FakeApi, pairingCode, smsCode } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';

const DAY_MS = 86_400_000;
const PUSH = 'POST /v1/sync/push';
const PULL = 'GET /v1/sync/pull';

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
  context = await web.browser.newContext({ viewport: { width: 1280, height: 800 } });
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
const heading = (name: string, target = page) => target.getByRole('heading', { name, exact: true });

async function pair() {
  await page.goto(web.origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await page.getByLabel('รหัสจับคู่ 8 หลัก').fill(pairingCode);
  await button('จับคู่เครื่อง').click();
  await heading('ใครกำลังขาย').waitFor();
}
async function reopen() {
  const size = page.viewportSize();
  await page.close();
  page = await newPage();
  if (size) await page.setViewportSize(size);
  await page.goto(web.origin);
}
async function enter() {
  await button(/^ฝน/).click();
  for (const digit of '7316') await button(digit).click();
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
/** ปิดบิลสมมติ เหมือนที่หน้ารับเงินจะทำ */
const sell = (count = 1, target = page) =>
  run<string[]>(
    `const operations = Array.from({ length: ${count} }, () => data.testSale(crypto.randomUUID()));
     await sync.recordOperations(database, operations);
     return operations.map(({ opId }) => opId);`,
    target,
  );
const status = () => run<SyncStatus>('return sync.readSyncStatus(database);');
const syncNow = () => run<boolean>('return sync.syncNow();');
const pendingBecomes = (count: number) =>
  vi.waitFor(async () => expect((await status()).pending).toBe(count), {
    timeout: 10_000,
    interval: 50,
  });
const useShop = async ({ hasShift = true } = {}) => {
  if (hasShift) await run('await skipOpenShift(database);');
  api.shopData = await run(`return shopData('vat', data.testId(1, 1), 0);`);
};

describe('ส่งบิลเอง', () => {
  const pairWithShop = async () => {
    await pair();
    await useShop();
    expect(await syncNow()).toBe(true);
  };

  it('ร้านเลิกใช้พร้อมเพย์ขณะ QR เปิด เลือกซ้ำแล้วกลับไปที่เงินสด', async () => {
    await pairWithShop();
    await enter();
    await page.locator('[class*="grid"] button').filter({ hasText: 'โซดา' }).click();
    await button('รับเงิน 12.00').click();
    await button('พร้อมเพย์').click();
    const qr = page.getByRole('img', { name: /^QR พร้อมเพย์/ });
    await qr.waitFor();
    const { shopData } = api;
    if (!shopData) throw new Error('ไม่มีข้อมูลร้าน');
    const rev = shopData.to + 1;
    const shops = shopData.shops.map((shop) => ({ ...shop, rev, settings: {} }));
    api.shopData = { ...shopData, to: rev, shops };
    expect(await syncNow()).toBe(true);
    // รอให้หน้าขายได้ข้อมูลร้านชุดใหม่
    await page.waitForTimeout(500);
    await qr.waitFor();
    await button('พร้อมเพย์').click();
    await button('พอดี').waitFor();
    expect(await button('พร้อมเพย์').count()).toBe(0);
  });

  it('ส่งทันทีที่บันทึก และไม่ส่งงานที่ส่งแล้วซ้ำ', async () => {
    await pairWithShop();
    const [first] = await sell();
    await pendingBecomes(0);
    const [second] = await sell();
    await pendingBecomes(0);
    expect([...api.received.keys()]).toEqual([first, second]);
    expect([...api.received.values()].map(({ seq }) => seq)).toEqual([1, 2]);
    expect(api.pushSizes.filter((size) => size > 0)).toEqual([1, 1]);
  });

  it('เน็ตหลุดก่อนถึงเซิร์ฟเวอร์ ต่อแล้วส่งครบเองตามลำดับ ครั้งละไม่เกิน 50', async () => {
    await pairWithShop();
    api.online = false;
    const sold = await sell(120);
    expect((await status()).pending).toBe(120);
    api.online = true;
    await pendingBecomes(0);
    expect([...api.received.keys()]).toEqual(sold);
    expect(Math.max(...api.pushSizes)).toBe(50);
  });

  it('เน็ตหลุดหลังเซิร์ฟเวอร์บันทึกแล้วแต่ยังไม่ได้คำตอบ ส่งใหม่แล้วไม่ซ้ำ', async () => {
    await pairWithShop();
    let cuts = 0;
    api.beforePushReply = async () => ++cuts > 2;
    const sold = await sell(3);
    await pendingBecomes(0);
    expect(cuts).toBeGreaterThan(2);
    expect([...api.received.keys()]).toEqual(sold);
  });

  it('บันทึกคำตอบลงเครื่องไม่สำเร็จ ส่งใหม่แล้วไม่ซ้ำ', async () => {
    await pairWithShop();
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      let failures = 2;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, value, key) {
        if (value.sentAt && failures-- > 0) throw new DOMException('เต็ม', 'QuotaExceededError');
        return key === undefined ? put.call(this, value) : put.call(this, value, key);
      };
    });
    const sold = await sell(3);
    await pendingBecomes(0);
    expect(api.pushSizes.filter((size) => size === 3).length).toBeGreaterThanOrEqual(3);
    expect([...api.received.keys()]).toEqual(sold);
  });

  it('ปิดแอประหว่างรอคำตอบ เปิดใหม่แล้วส่งต่อเอง', async () => {
    await pairWithShop();
    let arrived = () => {};
    const waiting = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    api.beforePushReply = async () => {
      if (api.received.size > 0) arrived();
      return api.received.size === 0;
    };
    const sold = await sell(3);
    await waiting;
    await page.close();
    api.beforePushReply = async () => true;
    page = await newPage();
    await page.goto(web.origin);
    await pendingBecomes(0);
    expect([...api.received.keys()]).toEqual(sold);
  });

  it('เปิดสองแท็บ ส่งทีละแท็บและแต่ละงานไปครั้งเดียว', async () => {
    await pairWithShop();
    const other = await newPage();
    await other.goto(web.origin);
    await heading('ใครกำลังขาย', other).waitFor();
    let active = 0;
    let most = 0;
    api.beforePushReply = async () => {
      active += 1;
      most = Math.max(most, active);
      await new Promise((resolve) => setTimeout(resolve, 100));
      active -= 1;
      return true;
    };
    await Promise.all([sell(30), sell(30, other), sell(30), sell(30, other)]);
    await pendingBecomes(0);
    expect(most).toBe(1);
    expect(api.received.size).toBe(120);
    expect(api.pushSizes.reduce((sum, size) => sum + size, 0)).toBe(120);
  });

  it('เซิร์ฟเวอร์ตอบไม่ครบชุด ส่งเฉพาะที่เหลือ', async () => {
    await pairWithShop();
    const sold = ['a', 'b'].map(() => crypto.randomUUID());
    // คำตอบแทนข้างล่างไม่ได้บันทึกงานแรกในเซิร์ฟเวอร์จำลอง จึงต้องไม่ถูกดูว่าหาย
    api.findsLost = false;
    api.overrides.set(PUSH, {
      json: {
        results: [{ opId: sold[0], status: 'quarantined', errorCode: 'missing_reference' }],
        serverTime: new Date().toISOString(),
        lastRev: 1,
      },
    });
    await run(`await sync.recordOperations(database, ${JSON.stringify(sold)}
      .map((id) => data.testSale(id)));`);
    await pendingBecomes(1);
    api.overrides.clear();
    await pendingBecomes(0);
    expect([...api.received.keys()]).toEqual([sold[1]]);
    expect((await status()).quarantined).toBe(1);
  });

  it('งานที่ทำให้ทั้งชุดถูกปฏิเสธไม่ขวางงานอื่น และยังอยู่ในคิว', async () => {
    await pairWithShop();
    api.online = false;
    const sold = await sell(5);
    const bad = sold[2];
    api.refusePush = (operations) =>
      operations.some(({ opId }) => opId === bad)
        ? FakeApi.refuse(413, 'too_large', 'ข้อมูลใหญ่เกินไป')
        : null;
    api.online = true;
    await pendingBecomes(1);
    await vi.waitFor(async () => expect((await status()).stuck).toBe(1));
    expect([...api.received.keys()]).toEqual(sold.filter((id) => id !== bad));

    api.refusePush = () => null;
    expect(await syncNow()).toBe(true);
    expect(await status()).toMatchObject({ pending: 0, stuck: 0 });
  });

  it('เซิร์ฟเวอร์ให้รอเพราะส่งข้อมูลเต็มเพดาน บิลยังอยู่ครบ ขายต่อได้ และส่งเองเมื่อรับได้', async () => {
    await pairWithShop();
    api.refusePush = () => FakeApi.refuse(429, 'send_limit', 'ส่งข้อมูลมากเกินไป');
    const sold = await sell(3);
    expect(await syncNow()).toBe(false);
    expect(await status()).toMatchObject({ pending: 3, stuck: 0, quarantined: 0 });
    sold.push(...(await sell(1)));
    api.refusePush = () => null;
    await pendingBecomes(0);
    expect([...api.received.keys()]).toEqual(sold);
  });

  it('พื้นที่เต็มจนเขียนลงเครื่องไม่ได้เลย ยังส่งบิลค้างถึงเซิร์ฟเวอร์ครบ และจบเองเมื่อมีที่ว่าง', async () => {
    await pairWithShop();
    api.online = false;
    const sold = await sell(120);
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = () => {
        throw new DOMException('เต็ม', 'QuotaExceededError');
      };
      Object.assign(globalThis, {
        freeSpace: () => {
          IDBObjectStore.prototype.put = put;
        },
      });
    });
    api.online = true;
    expect(await syncNow()).toBe(false);
    expect([...api.received.keys()]).toEqual(sold);
    expect((await status()).pending).toBe(120);
    await page.evaluate('freeSpace()');
    expect(await syncNow()).toBe(true);
    expect((await status()).pending).toBe(0);
    expect(api.received.size).toBe(120);
  });

  it('รหัสที่แอปรุ่นนี้ไม่รู้จักไม่ทำให้คิวติด', async () => {
    await pairWithShop();
    api.online = false;
    const sold = await sell(4);
    const answers = [
      { status: 'quarantined', errorCode: 'added_later' },
      { status: 'added_later', errorCode: null },
      { status: 'applied', errorCode: null },
      { status: 'applied' },
    ];
    api.refusePush = (operations) => ({
      json: {
        results: operations.map(({ opId }) => ({ opId, ...answers[sold.indexOf(opId)] })),
        serverTime: new Date().toISOString(),
        lastRev: 1,
      },
    });
    api.online = true;
    expect(await syncNow()).toBe(true);
    expect(await status()).toMatchObject({ pending: 1, stuck: 1, quarantined: 1 });
    api.refusePush = () => null;
    await sell();
    await pendingBecomes(0);
  });

  it('คำตอบที่ไม่ใช่ของระบบไม่นับว่าส่งแล้ว', async () => {
    await pairWithShop();
    api.overrides.set(PUSH, { json: { results: 'เข้าสู่ระบบ Wi-Fi' } });
    await sell();
    expect(await syncNow()).toBe(false);
    expect((await status()).pending).toBe(1);
    api.overrides.clear();
    await pendingBecomes(0);
  });

  it('ลบงานที่ส่งแล้วเกิน 30 วัน และไม่ลบงานที่ยังไม่ส่ง', async () => {
    await pairWithShop();
    // งานของกะที่เปิดอยู่ต้องเก็บไว้คิดยอดตอนปิดกะ
    await run(`await database.state.delete('shift');`);
    const [old] = await sell();
    await pendingBecomes(0);
    await run(`await database.operations.toCollection()
      .modify({ sentAt: Date.now() - 31 * ${DAY_MS} });`);
    const [recent] = await sell();
    await pendingBecomes(0);
    await vi.waitFor(async () => {
      const kept = await run<string[]>(
        'return (await database.operations.toArray()).map(({ opId }) => opId);',
      );
      expect(kept).toEqual([recent]);
    });
    expect(api.received.has(old ?? '')).toBe(true);
  });
});

describe('ดึงข้อมูลร้านเอง', () => {
  it('ได้สินค้าแล้วหน้าขายเปิดเอง และรับราคาใหม่โดยบิลที่ทำอยู่ไม่เปลี่ยน', async () => {
    await pair();
    await enter();
    await page.getByText('ยังไม่พร้อมขาย').waitFor();
    await useShop();
    await button('ลองใหม่').click();
    await button(/โซดา/).click();
    const total = (amount: string) => button(new RegExp(`${amount}$`));
    await total('12\\.00').waitFor();

    const shop = api.shopData;
    if (!shop) throw new Error('ไม่มีข้อมูลร้าน');
    api.shopData = {
      ...shop,
      to: 2,
      products: shop.products
        .filter(({ name }) => name === 'โซดา')
        .map((product) => ({ ...product, rev: 2, name: 'โซดาใหม่', priceSatang: 1500 })),
    };
    // คำตอบของการส่งบอกว่ามีของใหม่ โดยไม่ต้องรอรอบ 5 นาที
    await sell();
    await page.getByRole('region', { name: 'สินค้า' }).getByText('โซดาใหม่').waitFor();
    await total('12\\.00').waitFor();
    expect(await syncNow()).toBe(true);
  });
});

describe('การดึงที่มีปัญหาไม่ทำให้บิลต้องรอ', () => {
  const isReceived = (opId: string | undefined, timeout: number) =>
    vi.waitFor(() => expect(api.received.has(opId ?? '')).toBe(true), { timeout, interval: 20 });
  beforeEach(async () => {
    await pair();
    await useShop();
    expect(await syncNow()).toBe(true);
  });

  it('ดึงค้างไม่มีคำตอบ', async () => {
    await context.route('**/v1/sync/pull*', () => {});
    await run('void sync.syncNow();');
    const [sold] = await sell();
    await isReceived(sold, 1000);
  });

  it('ดึงล้มสะสมแล้วส่งล้มครั้งเดียว ลองส่งใหม่ในไม่กี่วินาที', async () => {
    api.shopData = null;
    for (let i = 0; i < 9; i += 1) await syncNow();
    let failures = 1;
    api.refusePush = (operations) =>
      operations.length > 0 && failures-- > 0 ? FakeApi.refuse(500, 'internal', 'ระบบขัดข้อง') : null;
    const [sold] = await sell();
    await isReceived(sold, 5000);
  });
});

describe('ป้ายรอส่ง', () => {
  const pill = (name: string) => button(name);
  const panel = () => page.getByRole('dialog', { name: 'การส่งข้อมูล' });
  const pairShop = async () => {
    await pair();
    await useShop();
    expect(await syncNow()).toBe(true);
  };
  const openShop = async () => {
    await pairShop();
    await enter();
    await pill('ส่งครบแล้ว').waitFor();
  };
  /** เหมือนที่หน้ารับเงินจะบันทึก */
  const order = (docNo: number, soldAt: string): OrderCreate => {
    const { lines, ...totals } = calculateBill({
      vatRateBp: null,
      lines: [
        { unitPriceSatang: 1200 * docNo, modifiersSatang: 0, qtyMilli: 1000, taxCategory: 'vat' },
      ],
    });
    const id = (n: number) => `01900000-0000-7000-8005-${n.toString(16).padStart(12, '0')}`;
    return {
      ...totals,
      shiftId: id(1),
      staffId: id(1),
      channel: 'counter',
      queueNo: null,
      soldAt,
      businessDate: soldAt.slice(0, 10),
      note: null,
      discountApprovedBy: null,
      lines: lines.map((line) => ({
        ...line,
        productId: id(1),
        name: 'โซดา',
        sellBy: 'piece',
        unitName: 'ชิ้น',
        modifiers: [],
        trackStock: true,
      })),
      payments: [
        {
          method: 'cash',
          amountSatang: totals.totalSatang,
          tenderedSatang: totals.totalSatang,
          confirmedBy: 'staff',
          externalRef: null,
          paidAt: soldAt,
        },
      ],
      document: {
        id: id(100 + docNo),
        seriesId: id(1),
        docNo,
        docType: 'receipt',
        taxProfileId: id(1),
        rdMachineCode: null,
        issuedAt: soldAt,
      },
    };
  };
  const sellReal = (count: number, soldAt = new Date().toISOString()) => {
    const orders = Array.from({ length: count }, (_, index) => order(index + 1, soldAt));
    return run(`await sync.recordOperations(database, ${JSON.stringify(orders)}.map((payload) => ({
      opId: crypto.randomUUID(), type: 'order.create', entityId: crypto.randomUUID(),
      occurredAt: payload.soldAt, payload,
    })));`);
  };

  it('จำนวนเปลี่ยนเองภายใน 1 วินาที และบอกเมื่อไม่มีเน็ต', async () => {
    await openShop();
    api.online = false;
    await sell(3);
    await pill('รอส่ง 3 รายการ').waitFor({ timeout: 1000 });
    await context.setOffline(true);
    await pill('ออฟไลน์ รอส่ง 3 รายการ').waitFor({ timeout: 1000 });
    await context.setOffline(false);
    await pill('รอส่ง 3 รายการ').waitFor({ timeout: 1000 });
    api.online = true;
    await pendingBecomes(0);
    await pill('ส่งครบแล้ว').waitFor({ timeout: 1000 });
  });

  it.each([360, 1280])('จอ %i px กดแล้วเห็นบิล 20 ใบแรก และลองส่งได้', async (width) => {
    await page.setViewportSize({ width, height: 800 });
    await openShop();
    api.online = false;
    // เกิน 24 ชั่วโมงแล้วป้ายเปลี่ยนเป็นคำเตือน จึงนับเวลาจากตอนรัน
    const soldAt = new Date(Date.now() - 3_600_000);
    const soldText = (options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat('th-TH', { ...options, timeZone: 'Asia/Bangkok' }).format(soldAt);
    await sellReal(25, soldAt.toISOString());
    await pill('รอส่ง 25 รายการ').waitFor();
    await expectAccessible(page);
    await page.screenshot({ path: `test-results/ui/sync-pill-${width}.png` });
    await pill('รอส่ง 25 รายการ').click();
    const bills = panel().getByRole('list', { name: 'บิลที่รอส่ง' }).getByRole('listitem');
    await expect.poll(() => bills.count()).toBe(20);
    const first = await bills.first().innerText();
    expect(first).toContain('R01A-000001');
    expect(first).toContain(soldText({ day: 'numeric', month: 'short' }));
    expect(first).toContain(soldText({ hour: '2-digit', minute: '2-digit' }));
    expect(first).toContain('12.00');
    await panel().getByText('แสดง 20 บิลแรก จากทั้งหมด 25 รายการ').waitFor();
    await panel()
      .getByText(/^ติดต่อระบบล่าสุด/)
      .waitFor();
    await expectAccessible(page);
    await page.screenshot({ path: `test-results/ui/sync-panel-${width}.png` });

    await panel().getByRole('button', { name: 'ลองส่งอีกครั้ง' }).click();
    await panel().getByText('ยังส่งไม่สำเร็จ').waitFor();
    api.online = true;
    await panel().getByRole('button', { name: 'ลองส่งอีกครั้ง' }).click();
    await panel().getByText('ส่งครบแล้ว').waitFor();
    expect(await bills.count()).toBe(0);
    await panel().getByRole('button', { name: 'ปิด' }).click();
    await pill('ส่งครบแล้ว').waitFor();
  });

  it('ปุ่มลองส่งตอบผลทันที แม้การดึงข้อมูลร้านค้างอยู่', async () => {
    await openShop();
    api.online = false;
    await sell();
    await context.route('**/v1/sync/pull**', () => {});
    await pill('รอส่ง 1 รายการ').click();
    await panel().getByRole('button', { name: 'ลองส่งอีกครั้ง' }).click();
    await panel().getByText('ยังส่งไม่สำเร็จ').waitFor({ timeout: 5000 });
    api.online = true;
    await panel().getByRole('button', { name: 'ลองส่งอีกครั้ง' }).click();
    await panel().getByText('ส่งครบแล้ว').waitFor({ timeout: 5000 });
  });

  it.each([360, 1280])('จอ %i px บอกเรื่องที่ต้องดูแลครบ และยังขายได้', async (width) => {
    await page.setViewportSize({ width, height: 800 });
    await pairShop();
    await page.evaluate(() => {
      navigator.storage.estimate = async () => ({ usage: 90_000_000, quota: 100_000_000 });
      navigator.storage.persisted = async () => false;
    });
    await enter();
    await pill('ส่งครบแล้ว ต้องดูแล').waitFor();
    api.online = false;
    await sellReal(1, new Date(Date.now() - DAY_MS - 60_000).toISOString());
    await run(`const record = await database.readState('sync');
      await database.writeState('sync',
        { ...record, clockSkewMs: ${-7 * 60_000}, stuck: 1, quarantined: 2 });`);
    await pill('รอส่ง 1 รายการ ต้องดูแล').click();
    for (const text of [
      'มีรายการค้างเกิน 24 ชั่วโมง',
      'นาฬิกาเครื่องนี้ช้าไป 7 นาที แอปใช้เวลาจริงในบิลให้แล้ว',
      'ระบบยังไม่รับ 1 รายการ',
      'พื้นที่ในเครื่องเหลือน้อย',
      'มี 2 รายการที่ระบบตรวจไม่ผ่าน',
      'เบราว์เซอร์อาจล้างข้อมูลเอง',
    ]) {
      await panel().getByText(text).waitFor();
    }
    await expectAccessible(page);
    await page.screenshot({ path: `test-results/ui/sync-attention-${width}.png` });
    await panel().getByRole('button', { name: 'ปิด' }).click();
    await button(/โซดา/).click();
    await page.screenshot({ path: `test-results/ui/sync-attention-pill-${width}.png` });
    await button(/12\.00$/)
      .first()
      .waitFor();
  });

  it('มีป้ายในทุกหน้าของเจ้าของบนเครื่องขาย', async () => {
    await pair();
    await button(/^เจ้าของสมมติ/).click();
    for (const digit of '482915') await button(digit).click();
    const menu = page.getByRole('navigation', { name: 'เมนูเจ้าของ' }).getByRole('button');
    await menu.first().waitFor();
    const names = await menu.allInnerTexts();
    expect(names.length).toBeGreaterThan(3);
    for (const name of names) {
      await menu.getByText(name, { exact: true }).click();
      await pill('ส่งครบแล้ว').waitFor();
    }
  });
});

describe('เปิดกะ', () => {
  const openShift = () => button('เปิดกะและเริ่มขาย');

  it('ไม่มีเน็ตก็เปิดได้ ส่งงานเดียวในชื่อคนเปิด และเปลี่ยนคนขายแล้วไม่ถามอีก', async () => {
    await pair();
    await useShop({ hasShift: false });
    expect(await syncNow()).toBe(true);
    api.online = false;
    await enter();
    for (const key of ['5', '00']) await button(key).click();
    await openShift().dblclick();
    await button(/โซดา/).waitFor();
    expect((await status()).pending).toBe(1);

    await button('เปลี่ยนคนขาย').click();
    await button(/^เจ้าของสมมติ/).click();
    for (const digit of '482915') await button(digit).click();
    await button(/โซดา/).waitFor();
    await reopen();
    await enter();
    await button(/โซดา/).waitFor();

    api.online = true;
    await pendingBecomes(0);
    const [operation, ...others] = api.received.values();
    expect(others).toEqual([]);
    expect(operation?.type).toBe('shift.open');
    expect(shiftOpenSchema.parse(operation?.payload)).toMatchObject({
      openedBy: '00000000-0000-4000-8000-000000000012',
      openingFloatSatang: 50_000,
    });
    expect(operation?.entityId).toBe(await run('return (await database.readState("shift")).id;'));
  });

  it('เห็นเวลาที่จะลงในบิล และเปิดกะได้แม้รู้ว่านาฬิกาคลาด', async () => {
    await pair();
    await useShop({ hasShift: false });
    expect(await syncNow()).toBe(true);
    await enter();
    await openShift().waitFor();
    api.online = false;
    await run(`const record = await database.readState('sync');
      await database.writeState('sync', { ...record, clockSkewMs: ${3 * DAY_MS} });`);
    await page.getByText(/^เวลาที่จะลงในบิล .+ เวลา \d\d:\d\d น\.$/).waitFor();
    await page.setViewportSize({ width: 360, height: 800 });
    await expectAccessible(page);
    await openShift().click();
    await button(/โซดา/).waitFor();
  });

  it('ไม่ได้ต่อเน็ตครบ 2 วัน บอกให้ต่อเน็ตก่อน แต่มีบิลค้างเปิดกะเพื่อขายบิลนั้นต่อได้', async () => {
    await pair();
    await useShop({ hasShift: false });
    expect(await syncNow()).toBe(true);
    api.online = false;
    await run(`const record = await database.readState('sync');
      await database.writeState('sync', { ...record, offlineMs: ${2 * DAY_MS} });`);
    await enter();
    await heading('ต่อเน็ตก่อนเปิดบิลใหม่').waitFor();
    await run(`const soda = (await sync.readCatalog(database)).products
        .find(({ name }) => name === 'โซดา');
      await sync.saveCart(database, { channel: 'takeaway', lines: [{
        id: 1, productId: soda.id, name: soda.name, sellBy: soda.sellBy,
        unitName: soda.unitName, taxCategory: soda.taxCategory,
        unitPriceSatang: soda.priceSatang, modifiersSatang: 0, qtyMilli: 1000, modifiers: [] }] });`);
    await reopen();
    await enter();
    await openShift().click();
    await button('รับเงิน 12.00').waitFor();
  });
});

describe('ไม่ต่อเน็ตนาน', () => {
  /** ย้ายครั้งล่าสุดที่ติดต่อเซิร์ฟเวอร์ แทนการรอจริง */
  const lastContact = (days: number) =>
    run(`const record = await database.readState('sync');
      await database.writeState('sync', { ...record, offlineMs: ${days * DAY_MS} });`);
  async function openShop() {
    await pair();
    await useShop();
    expect(await syncNow()).toBe(true);
    api.online = false;
    await enter();
  }

  it.each([360, 1280])(
    'จอ %i px เตือนเมื่อครบ 1 วัน ล็อกเมื่อครบ 2 วัน และต่อเน็ตแล้วขายต่อได้ทันที',
    async (width) => {
      await page.setViewportSize({ width, height: 800 });
      await openShop();
      await button(/โซดา/).waitFor();
      await sell(3);
      await lastContact(1.5);
      await page.getByText('ไม่ได้ต่อเน็ตมา 1 วัน').waitFor();
      await page.getByText('เหลืออีก 12 ชั่วโมง').waitFor();
      await page.getByText('มี 3 รายการรอส่ง').waitFor();
      await expectAccessible(page);
      await page.screenshot({ path: `test-results/ui/offline-${width}-warning.png` });
      await button(/โซดา/).click();

      // บิลที่ทำค้างยังปิดได้
      await lastContact(2);
      await page.getByText('ปิดบิลนี้ได้ แต่เปิดบิลใหม่ไม่ได้').waitFor();
      if (width < 960) await button(/^ดูบิล/).click();
      await page.waitForTimeout(550);
      await button(/^รับเงิน/).click();
      await button('พอดี').click();
      await button('ปิดบิล').click();
      await page.getByRole('heading', { name: 'ปิดบิลแล้ว' }).waitFor();
      await button('ขายบิลต่อไป').click();
      await heading('ต่อเน็ตก่อนเปิดบิลใหม่').waitFor();
      await reopen();
      await enter();
      await heading('ต่อเน็ตก่อนเปิดบิลใหม่').waitFor();
      await page.getByText('มี 4 รายการรอส่ง').waitFor();
      await page.keyboard.type('8850000000013');
      await page.keyboard.press('Enter');
      await page.getByText('เปิดฮอตสปอตในมือถือที่มีเน็ต').waitFor();
      await expectAccessible(page);
      await page.screenshot({ path: `test-results/ui/offline-${width}-lock.png` });
      await button('ลองเชื่อมต่ออีกครั้ง').click();
      await page.getByText('ยังต่อเซิร์ฟเวอร์ไม่ได้').waitFor();

      api.online = true;
      await button('ลองเชื่อมต่ออีกครั้ง').click();
      await button(/โซดา/).waitFor();
      expect(await run('return (await sync.readCart(database)).lines;')).toEqual([]);
      await pendingBecomes(0);
      expect(api.received.size).toBe(4);
    },
  );

  it('ปิดร้าน 3 วันแล้วเปิดเครื่องตอนมีเน็ต ขายได้เลยโดยไม่ต้องกดต่อเน็ต', async () => {
    await openShop();
    await lastContact(3);
    await heading('ต่อเน็ตก่อนเปิดบิลใหม่').waitFor();
    api.online = true;
    await reopen();
    await enter();
    await button(/โซดา/).waitFor();
    expect((await status()).offline.level).toBe('ok');
  });

  it('นาฬิกากระโดดไป 3 วันระหว่างมีเน็ต หน้าต่อเน็ตติดต่อเองแล้วขายต่อได้', async () => {
    await openShop();
    await button(/โซดา/).waitFor();
    api.online = true;
    expect(await syncNow()).toBe(true);
    await lastContact(3);
    await vi.waitFor(async () => expect((await status()).offline.level).toBe('ok'));
    await button(/โซดา/).waitFor();
  });

  it('หมุนนาฬิกาย้อนแล้วยังล็อก', async () => {
    await openShop();
    await run(`const record = await database.readState('sync');
      const now = Date.now();
      await database.writeState('sync',
        { ...record, offlineMs: ${2 * DAY_MS}, seenAt: now + ${DAY_MS} });`);
    await heading('ต่อเน็ตก่อนเปิดบิลใหม่').waitFor();
    // งานใหม่ที่เวลาย้อนหลังต้องไม่ลดเวลาที่เคยเห็น
    await sell();
    expect((await status()).offline.level).toBe('blocked');
  });
});

describe('เครื่องที่ถูกถอดหรือจับคู่ใหม่', () => {
  const revoke = () => {
    if (api.me.device) api.me.device.status = 'revoked';
  };

  it('รู้ว่าถูกถอดแล้วยังส่งงานค้างจนหมด แต่ไม่ดึงข้อมูลร้าน', async () => {
    await pair();
    api.online = false;
    const sold = await sell(2);
    revoke();
    api.online = true;
    await heading('เครื่องนี้ถูกถอดออกจากร้านแล้ว').waitFor({ timeout: 20_000 });
    await pendingBecomes(0);
    expect([...api.received.keys()]).toEqual(sold);
    await reopen();
    await heading('เครื่องนี้ถูกถอดออกจากร้านแล้ว').waitFor();
    api.syncCalls.length = 0;
    expect(await syncNow()).toBe(true);
    expect(api.syncCalls).not.toContain(PULL);
  });

  it('แท็บหนึ่งรู้ว่าถูกถอดแล้ว อีกแท็บเลิกขายด้วยแม้ไม่มีเน็ต', async () => {
    await pair();
    api.online = false;
    await run(`const access = await database.readState('access');
      await database.writeState('access', { ...access, revoked: true });`);
    await syncNow();
    await heading('เครื่องนี้ถูกถอดออกจากร้านแล้ว').waitFor();
  });

  it.each([360, 1280])('จอ %i px บอกจำนวนที่ยังไม่ส่งก่อนจับคู่ใหม่', async (width) => {
    await page.setViewportSize({ width, height: 800 });
    await pair();
    api.overrides.set(PUSH, FakeApi.refuse(500, 'internal', 'ระบบขัดข้อง'));
    await sell(2);
    revoke();
    await reopen();
    await heading('เครื่องนี้ถูกถอดออกจากร้านแล้ว').waitFor();
    await page.getByText('มี 2 รายการที่ยังไม่ได้ส่ง').waitFor();
    await expectAccessible(page);
    await page.screenshot({ path: `test-results/ui/revoked-${width}-unsent.png` });
    await button('ใส่รหัสจับคู่ใหม่').click();
    await page.getByText('มี 2 รายการที่ยังไม่ได้ส่ง').waitFor();
    await button('ลองส่งอีกครั้ง').click();
    await page.getByText('ยังส่งไม่สำเร็จ').waitFor();
    await expectAccessible(page);
    await page.screenshot({ path: `test-results/ui/pair-${width}-unsent.png` });
    api.overrides.clear();
    await button('ลองส่งอีกครั้ง').click();
    await page.getByText('รายการที่ยังไม่ได้ส่ง').waitFor({ state: 'detached' });
    expect(api.received.size).toBe(2);
  });

  it('เจ้าของที่จะจับคู่เครื่องนี้ใหม่จากหน้าเครื่องขายเห็นจำนวนที่ยังไม่ส่ง', async () => {
    await pair();
    api.overrides.set(PUSH, FakeApi.refuse(500, 'internal', 'ระบบขัดข้อง'));
    await sell(2);
    revoke();
    await reopen();
    await button('ใส่รหัสจับคู่ใหม่').click();
    await button('ฉันเป็นเจ้าของ เข้าด้วยเบอร์โทร').click();
    await page.getByLabel('เบอร์โทร').fill('0812345678');
    await button('ส่งรหัสทาง SMS').click();
    await page.getByLabel('รหัสจาก SMS').fill(smsCode);
    await button('ไปต่อ').click();
    await heading('เครื่องขาย').waitFor();
    await page.getByText('มี 2 รายการที่ยังไม่ได้ส่ง').waitFor();
  });

  it('งานของเครื่องเดิมไม่ถูกส่งในนามเครื่องใหม่', async () => {
    await pair();
    api.online = false;
    await sell(2);
    // อีกแท็บได้รหัสเครื่องใหม่จากเซิร์ฟเวอร์แล้ว แต่ฐานในเครื่องยังไม่เปลี่ยน
    api.me.device = null;
    api.enrollDevice();
    api.online = true;
    expect(await syncNow()).toBe(false);
    expect(api.received.size).toBe(0);
    expect((await status()).pending).toBe(2);
  });
});
