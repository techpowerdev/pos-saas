import { readFile } from 'node:fs/promises';
import type { ShiftList } from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import readSheets from 'read-excel-file/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeApi } from './fake-api.ts';
import { salesExport } from './sales-export.ts';
import { expectAccessible, startWeb } from './web.ts';

let web: Awaited<ReturnType<typeof startWeb>>;
let context: BrowserContext;
let page: Page;
let api: FakeApi;
const pageErrors: Error[] = [];
const FILE = 'ยอดขาย-2026-12-24-ถึง-2026-12-25.xlsx';
const EXPORT = 'GET /v1/reports/export';

beforeAll(async () => {
  web = await startWeb();
});
afterAll(() => web?.close());

async function open(options: Parameters<typeof web.browser.newContext>[0] = {}) {
  context = await web.browser.newContext({ viewport: { width: 360, height: 780 }, ...options });
  context.setDefaultTimeout(10_000);
  await api.attach(context);
  page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error));
}
beforeEach(async () => {
  pageErrors.length = 0;
  api = new FakeApi();
  api.salesReport = () => salesExport().report;
  api.shiftList = (): ShiftList => ({
    from: '2026-12-24',
    to: '2026-12-25',
    readAt: '2026-12-25T14:42:00.000Z',
    shifts: salesExport().shifts,
    openBefore: { count: 0, oldestOpenedAt: null },
    futureShifts: { count: 0, firstOpenedAt: null },
  });
  await open();
});
afterEach(async () => {
  await context.close();
  expect(pageErrors).toEqual([]);
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const text = (value: string) => page.getByText(value, { exact: true });
async function openReport() {
  api.signInAs('otp');
  await page.goto(web.origin);
  await button('รายงาน').click();
  await button('ส่งออก Excel').waitFor();
}
const slowExport = () => {
  let release = () => {};
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  api.slowReply = { to: EXPORT, until };
  return () => release();
};

it('ได้ไฟล์ของช่วงที่ดูอยู่ เปิดอ่านได้ครบทุกแผ่น ทั้งจากหน้ายอดขายและหน้ากะ', async () => {
  await openReport();
  for (const view of ['ยอดขาย', 'กะ']) {
    await button(view).click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      button('ส่งออก Excel').click(),
    ]);
    expect(download.suggestedFilename()).toBe(FILE);
    const sheets = await readSheets(await readFile(await download.path()));
    expect(sheets.map(({ sheet }) => sheet)).toEqual([
      'สรุป',
      'รายวัน',
      'บิล',
      'รายการขาย',
      'คืนเงิน',
      'กะ',
      'เงินเข้า-ออก',
    ]);
    expect(sheets.find(({ sheet }) => sheet === 'รายการขาย')?.data[2]?.[2]).toBe('=SUM(A1:A9)');
    await text('ดาวน์โหลดไฟล์แล้ว').waitFor();
    await text(FILE).waitFor();
  }
  await expectAccessible(page);
  expect(api.exportQueries).toEqual([
    { from: '2026-12-24', to: '2026-12-25' },
    { from: '2026-12-24', to: '2026-12-25' },
  ]);
});

it('ระหว่างทำไฟล์กดซ้ำไม่ได้ สลับไปหน้ากะได้ แต่เปลี่ยนช่วงแล้วยกเลิกไฟล์เดิม', async () => {
  let downloads = 0;
  await openReport();
  page.on('download', () => {
    downloads += 1;
  });
  const release = slowExport();
  await button('ส่งออก Excel').click();
  await text('กำลังทำไฟล์').waitFor();
  expect(await button('ส่งออก Excel').count()).toBe(0);
  await expectAccessible(page);
  await button('กะ').click();
  await page.getByRole('list', { name: 'กะ', exact: true }).waitFor();
  await text('กำลังทำไฟล์').waitFor();

  await button('เมื่อวาน').click();
  await button('ส่งออก Excel').waitFor();
  const late = page.waitForResponse(/reports\/export/);
  release();
  await late;
  await page.waitForTimeout(300);
  expect(downloads).toBe(0);
  expect(await text('ดาวน์โหลดไฟล์แล้ว').count()).toBe(0);
});

it('เน็ตหลุดหรือช่วงใหญ่เกินเพดาน บอกเหตุผล ไม่มีไฟล์ และลองใหม่ได้', async () => {
  let downloads = 0;
  await openReport();
  page.on('download', () => {
    downloads += 1;
  });
  api.loseReplyTo = EXPORT;
  await button('ส่งออก Excel').click();
  await text('ยังไม่ได้ไฟล์ เพราะต่อเซิร์ฟเวอร์ไม่ได้').waitFor();
  await expectAccessible(page);

  const tooLarge = 'ช่วงนี้มี 20,001 บิล เลือกช่วงให้สั้นลง';
  api.overrides.set(EXPORT, FakeApi.refuse(409, 'export_too_large', tooLarge));
  await button('ส่งออก Excel').click();
  await text(tooLarge).waitFor();
  api.overrides.set(EXPORT, FakeApi.refuse(503, 'shop_busy', 'ร้านนี้มีงานที่กำลังทำอยู่'));
  await button('ส่งออก Excel').click();
  await text('ร้านนี้มีงานที่กำลังทำอยู่').waitFor();
  expect(downloads).toBe(0);

  api.overrides.delete(EXPORT);
  await button('ส่งออก Excel').click();
  await text('ดาวน์โหลดไฟล์แล้ว').waitFor();

  api.me.owner = null;
  await button('ส่งออก Excel').click();
  await page.getByRole('heading', { name: 'ใส่เบอร์โทรของเจ้าของร้าน' }).waitFor();
});

it('ออกจากหน้ารายงานแล้วไม่มีข้อมูลค้างในเครื่อง', async () => {
  await openReport();
  await Promise.all([page.waitForEvent('download'), button('ส่งออก Excel').click()]);
  await button('สินค้า').click();
  const stored = await page.evaluate(async () => {
    const cached: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      cached.push(...(await cache.keys()).map(({ url }) => url));
    }
    return JSON.stringify([cached, { ...localStorage }, { ...sessionStorage }]);
  });
  expect(stored).not.toContain('/v1/');
  expect(stored).not.toContain('R01A-000001');
});

async function openOnIphone() {
  await context.close();
  await open({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
  });
  await page.addInitScript(() => {
    const shared: string[] = [];
    Object.assign(window, { shared });
    navigator.canShare = () => true;
    navigator.share = async ({ files }: ShareData) => {
      if (!navigator.userActivation.isActive) throw new DOMException('', 'NotAllowedError');
      shared.push(files?.[0]?.name ?? '');
      if (shared.length === 1) throw new DOMException('', 'AbortError');
    };
  });
  await openReport();
  await button('ส่งออก Excel').click();
  await text('ไฟล์พร้อมแล้ว').waitFor();
}

it('iPhone รอให้แตะบันทึก ปิดเมนูแชร์แล้วกดใหม่ได้', async () => {
  await openOnIphone();
  await expectAccessible(page);
  await page.screenshot({ path: 'test-results/ui/sales-export-iphone.png', fullPage: true });
  const shared = () => page.evaluate(() => (window as unknown as { shared: string[] }).shared);
  expect(await shared()).toEqual([]);
  await button('บันทึกไฟล์').click();
  await expect.poll(shared).toEqual([FILE]);
  await button('บันทึกไฟล์').click();
  await expect.poll(shared).toEqual([FILE, FILE]);
});

it.each(['อัปเดตยอด', 'กะ'])('iPhone กด "%s" แล้วยอดบนจอใหม่ ไฟล์เดิมจึงใช้ไม่ได้', async (name) => {
  await openOnIphone();
  await button(name).click();
  await button('ส่งออก Excel').waitFor();
  expect(await button('บันทึกไฟล์').count()).toBe(0);
  await button('ส่งออก Excel').click();
  await text('ไฟล์พร้อมแล้ว').waitFor();
  expect(api.exportQueries).toHaveLength(2);
});

it('กดอัปเดตยอดระหว่างทำไฟล์ ยกเลิกไฟล์ที่ใช้ยอดเก่า', async () => {
  await openReport();
  const release = slowExport();
  await button('ส่งออก Excel').click();
  await text('กำลังทำไฟล์').waitFor();
  await button('อัปเดตยอด').click();
  await button('ส่งออก Excel').waitFor();
  const late = page.waitForResponse(/reports\/export/);
  release();
  await late;
  await page.waitForTimeout(300);
  expect(await text('ดาวน์โหลดไฟล์แล้ว').count()).toBe(0);
});

describe.each([
  [360, 'normal'],
  [360, 'large'],
  [600, 'normal'],
  [600, 'large'],
  [1280, 'normal'],
  [1280, 'large'],
] as const)('จอกว้าง %i px ตัวหนังสือแบบ %s', (width, textSize) => {
  it('ปุ่มและข้อความของการส่งออกไม่ล้นและผ่านตัวตรวจการเข้าถึง', async () => {
    await page.setViewportSize({ width, height: 800 });
    await openReport();
    await page.evaluate((size) => {
      document.documentElement.dataset.textSize = size;
    }, textSize);
    await expectAccessible(page);
    await button('ส่งออก Excel').click();
    await text('ดาวน์โหลดไฟล์แล้ว').waitFor();
    await expectAccessible(page);
    await page.screenshot({ path: `test-results/ui/sales-export-${width}-${textSize}.png` });
  });
});
