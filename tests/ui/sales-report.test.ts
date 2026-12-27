import { daysInRange, type SalesReport } from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeApi, pairingCode } from './fake-api.ts';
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
  api.salesReport = ({ period, from, to }) => {
    if (from && to) return rangeReport(from, to);
    return period === 'last_7_days' ? rangeReport('2026-12-19', '2026-12-25') : dayReport();
  };
  context = await web.browser.newContext({
    viewport: { width: 360, height: 780 },
    deviceScaleFactor: 2,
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

const id = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
const button = (name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const heading = (name: string) => page.getByRole('heading', { name, exact: true });
const text = (value: string) => page.getByText(value, { exact: true });
const shot = (name: string) =>
  page.screenshot({ path: `test-results/ui/report-${name}.png`, fullPage: true });

const names = ['ลาเต้เย็น', 'ชาไทย', 'ครัวซองต์เนยสดอบใหม่ไส้ช็อกโกแลตเฮเซลนัท', 'อเมริกาโน่', 'เมล็ดกาแฟ'];
const hourTotals = [15_000, 38_000, 80_000, 65_000, 52_000, 145_000, 90_000, 60_000, 0, 30_000];

const NO_REFUNDS: SalesReport['refunds'] = { count: 0, totalSatang: 0, methods: [] };
const WITH_REFUNDS = {
  netSatang: 563_500,
  refunds: {
    count: 2,
    totalSatang: 11_500,
    methods: [
      { method: 'cash', amountSatang: 10_000 },
      { method: 'transfer', amountSatang: 1500 },
    ],
  },
} satisfies Partial<SalesReport>;

function dayReport(change: Partial<SalesReport> = {}): SalesReport {
  return {
    from: '2026-12-25',
    to: '2026-12-25',
    readAt: '2026-12-25T11:42:00.000Z',
    billCount: 96,
    totalSatang: 575_000,
    netSatang: 575_000,
    refunds: NO_REFUNDS,
    serviceChargeSatang: 0,
    averageSatang: 5990,
    grossProfitSatang: 431_800,
    uncosted: { productCount: 2, totalSatang: 42_000 },
    days: [{ date: '2026-12-25', billCount: 96, totalSatang: 575_000, refundSatang: 0 }],
    hours: hourTotals.map((totalSatang, index) => ({ hour: index + 7, totalSatang })),
    payments: [
      { method: 'promptpay', amountSatang: 421_000 },
      { method: 'cash', amountSatang: 154_000 },
    ],
    topProducts: names.map((name, index) => ({
      productId: id(index + 1),
      name,
      unitName: index === 4 ? 'กก.' : 'แก้ว',
      qtyMilli: index === 4 ? 1250 : 28_000 - index * 1000,
      totalSatang: 182_000 - index * 20_000,
    })),
    registers: [
      { id: id(50), name: 'หน้าร้าน', pendingOps: 0, lastSeenAt: '2026-12-25T11:40:00.000Z' },
    ],
    quarantined: { billCount: 0, totalSatang: 0 },
    ...change,
  };
}

function rangeReport(from: string, to: string): SalesReport {
  const days = daysInRange({ from, to }).map((date, index) => ({
    date,
    billCount: 70 + (index % 7) * 5,
    totalSatang: 598_000 + ((index * 7919) % 11) * 100_000,
    refundSatang: index === 2 ? 11_500 : 0,
  }));
  const totalSatang = days.reduce((sum, day) => sum + day.totalSatang, 0);
  return dayReport({
    from,
    to,
    days,
    hours: [],
    billCount: days.reduce((sum, day) => sum + day.billCount, 0),
    totalSatang,
    ...WITH_REFUNDS,
    netSatang: totalSatang - 11_500,
  });
}

const EMPTY = {
  billCount: 0,
  totalSatang: 0,
  netSatang: 0,
  refunds: NO_REFUNDS,
  averageSatang: null,
  grossProfitSatang: null,
  uncosted: { productCount: 0, totalSatang: 0 },
  days: [{ date: '2026-12-25', billCount: 0, totalSatang: 0, refundSatang: 0 }],
  hours: [],
  payments: [],
  topProducts: [],
};
const INCOMPLETE = {
  registers: [
    { id: id(50), name: 'หน้าร้าน', pendingOps: 0, lastSeenAt: '2026-12-25T11:40:00.000Z' },
    { id: id(51), name: 'ชั้นสอง', pendingOps: 6, lastSeenAt: '2026-12-25T09:20:00.000Z' },
  ],
  quarantined: { billCount: 1, totalSatang: 8500 },
};

async function openReport() {
  api.signInAs('otp');
  await page.goto(web.origin);
  await button('รายงาน').click();
  await heading('รายงาน').waitFor();
}

describe('รายงานยอดขาย', () => {
  it('เปิดมาเป็นวันนี้ เห็นยอด กราฟรายชั่วโมง วิธีรับเงิน และขายดี', async () => {
    await openReport();
    await heading('25 ธ.ค. 2569').waitFor();
    for (const value of ['5,750.00', '96', '59.90', '4,318.00', '4,210.00', '28 แก้ว', '1.25 กก.']) {
      await text(value).waitFor();
    }
    await page.getByText('ข้อมูลถึง 25 ธ.ค. 18:42').waitFor();
    await page.getByText('กำไรไม่รวมยอดขาย 420.00 ของ 2 สินค้า').waitFor();
    await page.getByText('หักส่วนลดและคืนเงินแล้ว').waitFor();
    expect(await page.getByText(/^คืนเงิน|ค่าบริการ/).count()).toBe(0);
    await page.getByText('หน้าร้าน ติดต่อล่าสุด').waitFor();
    expect(await text('ยอดอาจยังไม่ครบ').count()).toBe(0);
    // โปรแกรมอ่านจออ่านค่าของทุกแท่งได้ รวมชั่วโมงที่ไม่มีบิล
    const bars = page.getByRole('listitem').filter({ hasText: /^\d\d:00-\d\d:59 .* บาท$/ });
    expect(await bars.count()).toBe(10);
    expect(await bars.nth(8).textContent()).toBe('15:00-15:59 0.00 บาท');
    await page.getByText(/^12:00-12:59 สูงสุด/).waitFor();
    await shot('today');
    await bars.nth(0).hover();
    await page.getByText(/^07:00-07:59 150.00$/).waitFor();
    await heading('รายงาน').hover();
    await page.getByText(/^12:00-12:59 สูงสุด/).waitFor();
    expect(api.reportQueries[0]).toEqual({ period: 'today' });
  });

  it('บอกค่าบริการเฉพาะเมื่อมี และบอกว่ายอดของสินค้าไม่รวม', async () => {
    api.salesReport = () => dayReport({ serviceChargeSatang: 48_500 });
    await openReport();
    await page.getByText('ในนี้เป็นค่าบริการ').waitFor();
    await text('485.00').waitFor();
    await page.getByText('ยอดของสินค้าไม่รวมค่าบริการ').waitFor();
  });

  it('แตะแท่งบนจอสัมผัสแล้วยอดค้างให้อ่านหลังยกนิ้ว', async () => {
    await context.close();
    context = await web.browser.newContext({
      viewport: { width: 360, height: 780 },
      hasTouch: true,
      isMobile: true,
    });
    context.setDefaultTimeout(10_000);
    await api.attach(context);
    page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(error));
    await openReport();
    const readout = page.getByText(/^\d\d:00-\d\d:59 (สูงสุด )?[\d,.]+$/);
    await page.getByText(/^12:00-12:59 สูงสุด/).waitFor();
    for (const [hour, value] of [
      ['07', '150.00'],
      ['09', '800.00'],
    ]) {
      await page
        .getByRole('listitem')
        .filter({ hasText: `${hour}:00-${hour}:59` })
        .tap();
      await page.waitForTimeout(100);
      expect(await readout.textContent()).toBe(`${hour}:00-${hour}:59 ${value}`);
    }
  });

  it('ยังไม่มีบิลแต่มีรายการรอส่ง เตือนว่ายอดยังไม่ครบ และอัปเดตยอดได้', async () => {
    let report = dayReport({ ...EMPTY, ...INCOMPLETE });
    api.salesReport = () => report;
    await openReport();
    await text('ยังไม่มีบิลในช่วงนี้').waitFor();
    await text('0.00').waitFor();
    expect(await text('เฉลี่ยต่อบิล').count()).toBe(0);
    await text('ชั้นสอง มีรายการรอส่ง 6 รายการ ติดต่อล่าสุด 25 ธ.ค. 16:20').waitFor();
    await text('มี 1 บิลที่ต้องตรวจ ยอด 85.00 ยังไม่รวมในรายงาน').waitFor();
    await expectAccessible(page);
    await shot('empty');

    report = dayReport({ grossProfitSatang: null });
    await button('อัปเดตยอด').click();
    await text('5,750.00').waitFor();
    await text('ยังบอกไม่ได้').waitFor();
    expect(await text('ยอดอาจยังไม่ครบ').count()).toBe(0);
  });

  it('วันที่มีการคืนเงินเห็นยอดสุทธิ ยอดก่อนหัก ยอดคืน และวิธีคืน', async () => {
    let report = dayReport(WITH_REFUNDS);
    api.salesReport = () => report;
    await openReport();
    for (const value of ['5,635.00', '5,750.00', 'คืนเงิน 2 ใบ', '−115.00', 'โอน']) {
      await text(value).first().waitFor();
    }
    await heading('คืนเงินทางไหน').waitFor();
    await page.getByText('ยอดด้านล่างยังไม่หักคืนเงิน').waitFor();
    await expectAccessible(page);
    await shot('refunds');

    // วันที่ไม่มีบิลแต่คืนบิลเก่า
    const refunds = {
      count: 1,
      totalSatang: 8000,
      methods: [{ method: 'cash' as const, amountSatang: 8000 }],
    };
    report = dayReport({ ...EMPTY, netSatang: -8000, refunds });
    await button('อัปเดตยอด').click();
    await text('−80.00').first().waitFor();
    await heading('คืนเงินทางไหน').waitFor();
    expect(await text('ยังไม่มีบิลในช่วงนี้').count()).toBe(0);
    expect(await heading('ขายดี').count()).toBe(0);
    await shot('refunds-only');
  });

  it('เลือกวันเอง ช่วงที่ผิดบอกวิธีแก้โดยไม่ส่งคำขอ แล้วแก้ช่วงเดิมต่อได้', async () => {
    await openReport();
    await text('5,750.00').waitFor();
    const sent = api.reportQueries.length;
    await button('เลือกวัน').click();
    await text('25 ธ.ค. 2569 รวม 1 วัน').waitFor();
    expect(await text('5,750.00').count()).toBe(0);
    const [from, to] = [page.getByLabel('ตั้งแต่'), page.getByLabel('ถึง', { exact: true })];
    await from.fill('2026-12-26');
    await button('ดูรายงาน').click();
    await text('วันเริ่มต้องไม่อยู่หลังวันสุดท้าย').waitFor();
    await from.fill('2026-09-24');
    await text('เลือกช่วงวันที่ได้ไม่เกิน 92 วัน').waitFor();
    await from.fill('');
    await text('เลือกวันเริ่มและวันสุดท้ายให้ครบ').waitFor();
    await expectAccessible(page);
    expect(api.reportQueries).toHaveLength(sent);

    await from.fill('2026-12-20');
    await to.fill('2026-12-24');
    await page.getByText(/ธ.ค. 2569 รวม 5 วัน$/).waitFor();
    await shot('custom');
    await button('ดูรายงาน').click();
    await heading('ยอดขายรายวัน').waitFor();
    expect(api.reportQueries.at(-1)).toEqual({ from: '2026-12-20', to: '2026-12-24' });
    expect(await text('คืน −115.00').count()).toBe(1);
    // ใหม่สุดอยู่บน
    expect(await page.getByRole('row').nth(1).textContent()).toMatch(/^24 ธ.ค./);
    await button('เปลี่ยนช่วงวันที่').click();
    expect(await from.inputValue()).toBe('2026-12-20');

    // โหลดไม่สำเร็จแล้วแก้ช่วงต่อ วันที่ที่กรอกต้องไม่หาย
    await from.fill('2026-12-22');
    api.online = false;
    await button('ดูรายงาน').click();
    await text('ดูรายงานได้เมื่อมีเน็ต').waitFor();
    await button('เลือกวัน').click();
    expect(await from.inputValue()).toBe('2026-12-22');
  });

  it('แตะช่วงใหม่แล้วยอดเดิมหายในการวาดจอครั้งเดียวกัน', async () => {
    await openReport();
    await text('5,750.00').waitFor();
    for (const name of ['เมื่อวาน', 'เลือกวัน']) {
      await text('5,750.00').waitFor();
      const after = await button(name).evaluate(async (element: HTMLElement) => {
        element.click();
        await Promise.resolve();
        return { pressed: element.ariaPressed, page: document.body.textContent };
      });
      expect(after.pressed).toBe('true');
      expect(after.page).not.toContain('5,750.00');
    }
  });

  it('เปลี่ยนช่วงระหว่างโหลด ไม่มีผลของช่วงเดิมขึ้นมาทับ', async () => {
    await openReport();
    await text('5,750.00').waitFor();
    let release = () => {};
    const until = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.slowReply = { to: 'GET /v1/reports/sales', until };
    await button('เมื่อวาน').click();
    await text('กำลังโหลด').waitFor();
    expect(await text('5,750.00').count()).toBe(0);
    await expect.poll(() => api.reportQueries.at(-1)).toEqual({ period: 'yesterday' });
    api.slowReply = null;
    await button('7 วัน').click();
    await heading('ยอดขายรายวัน').waitFor();
    const late = page.waitForResponse(/period=yesterday/);
    release();
    await late;
    await page.waitForTimeout(100);
    await heading('ยอดขายรายวัน').waitFor();
    expect(await heading('ยอดขายรายชั่วโมง').count()).toBe(0);
  });

  it('ไม่มีเน็ตหรือโหลดไม่สำเร็จ บอกเหตุผลและลองใหม่ได้ โดยไม่มียอดค้าง', async () => {
    await openReport();
    await text('5,750.00').waitFor();
    api.online = false;
    await button('อัปเดตยอด').click();
    await text('ดูรายงานได้เมื่อมีเน็ต').waitFor();
    for (const value of ['5,750.00', '0.00']) expect(await text(value).count()).toBe(0);
    await expectAccessible(page);
    await shot('offline');

    api.online = true;
    const path = 'GET /v1/reports/sales';
    api.overrides.set(path, FakeApi.refuse(400, 'bad_request', 'ข้อมูลที่ส่งมาไม่ถูกต้อง'));
    await button('ลองใหม่').click();
    await text('ข้อมูลที่ส่งมาไม่ถูกต้อง').waitFor();
    // ตอบ 5xx แต่ไม่ใช่เพราะเน็ต จึงต้องเห็นเหตุผลจริง
    api.overrides.set(path, FakeApi.refuse(503, 'shop_busy', 'ร้านนี้มีงานที่กำลังทำอยู่'));
    await button('ลองใหม่').click();
    await text('ร้านนี้มีงานที่กำลังทำอยู่').waitFor();
    expect(await text('ดูรายงานได้เมื่อมีเน็ต').count()).toBe(0);
    api.overrides.delete(path);
    await button('ลองใหม่').click();
    await text('5,750.00').waitFor();
  });

  it('สิทธิ์เจ้าของหมดอายุแล้วกลับไปหน้าเข้าใช้', async () => {
    await openReport();
    await text('5,750.00').waitFor();
    api.me.owner = null;
    await button('อัปเดตยอด').click();
    await heading('ใส่เบอร์โทรของเจ้าของร้าน').waitFor();
  });
});

it('บนเครื่องขาย คนขายไม่เห็นรายงาน และไม่มียอดค้างหลังเจ้าของล็อก', async () => {
  api.staff.push({ id: id(12), name: 'ฝน', role: 'cashier', pin: '7316' });
  await page.goto(web.origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await page.getByLabel('รหัสจับคู่ 8 หลัก').fill(pairingCode);
  await button('จับคู่เครื่อง').click();
  await heading('ใครกำลังขาย').waitFor();
  const enter = async (name: RegExp, pin: string) => {
    await button(name).click();
    for (const digit of pin) await button(digit).click();
  };
  await enter(/^เจ้าของสมมติ/, '482915');
  await button('รายงาน').click();
  await text('5,750.00').waitFor();
  await button('เปลี่ยนคนขาย').click();
  await enter(/^ฝน/, '7316');
  await button('สินค้า').waitFor();
  expect(await button('รายงาน').count()).toBe(0);
  expect(await text('5,750.00').count()).toBe(0);
  const stored = await page.evaluate(async () => {
    const databases = await indexedDB.databases();
    const rows: unknown[] = [];
    for (const { name = '' } of databases) {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      for (const store of database.objectStoreNames) {
        const request = database.transaction(store).objectStore(store).getAll();
        rows.push(
          await new Promise((resolve) => (request.onsuccess = () => resolve(request.result))),
        );
      }
      database.close();
    }
    return JSON.stringify([rows, { ...localStorage }, { ...sessionStorage }]);
  });
  for (const value of ['575000', '431800']) expect(stored).not.toContain(value);
});

describe.each([
  [360, 'normal'],
  [360, 'large'],
  [600, 'normal'],
  [600, 'large'],
  [1280, 'normal'],
  [1280, 'large'],
] as const)('จอกว้าง %i px ตัวหนังสือแบบ %s', (width, textSize) => {
  it('ไม่ล้นและผ่านตัวตรวจการเข้าถึง ทั้งวันเดียว เลือกวัน และ 92 วัน', async () => {
    await page.setViewportSize({ width, height: 800 });
    await openReport();
    await page.evaluate((size) => {
      document.documentElement.dataset.textSize = size;
    }, textSize);
    api.salesReport = ({ from, to }) =>
      from && to
        ? { ...rangeReport(from, to), totalSatang: 12_345_678_900, netSatang: 12_345_678_900 }
        : dayReport({
            ...INCOMPLETE,
            ...WITH_REFUNDS,
            totalSatang: 12_345_678_900,
            netSatang: 12_345_678_900,
          });
    await button('อัปเดตยอด').click();
    await text('123,456,789.00').first().waitFor();
    await expectAccessible(page);
    await shot(`${width}-${textSize}-day`);

    await button('เลือกวัน').click();
    await page.getByLabel('ตั้งแต่').fill('2026-09-25');
    await expectAccessible(page);
    await button('ดูรายงาน').click();
    await heading('ยอดขายรายวัน').waitFor();
    expect(await page.getByRole('row').count()).toBe(93);
    await expectAccessible(page);
    await shot(`${width}-${textSize}-range`);
  });
});
