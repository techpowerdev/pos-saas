import type { ShiftDetail, ShiftList, ShiftSummary } from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeApi } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';

let web: Awaited<ReturnType<typeof startWeb>>;
let context: BrowserContext;
let page: Page;
let api: FakeApi;
const pageErrors: Error[] = [];

const id = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
const READ_AT = '2026-12-25T14:42:00.000Z';

type Closing = NonNullable<ShiftSummary['closing']>;

/** ยอดตามตารางตัวอย่างใน spec */
function shiftOf(
  n: number,
  openedAt: string,
  closing: Partial<Closing> | null,
  change: Partial<ShiftSummary> = {},
): ShiftSummary {
  return {
    id: id(n),
    registerName: 'หน้าร้าน',
    openedAt,
    openedByName: 'นิด',
    isDeviceRevoked: false,
    billCount: 6,
    totalSatang: 42_000,
    payments: [
      { method: 'cash', amountSatang: 27_000 },
      { method: 'promptpay', amountSatang: 15_000 },
    ],
    openingFloatSatang: 100_000,
    cashSalesSatang: 27_000,
    cashRefundsSatang: 6500,
    payInSatang: 10_000,
    payOutSatang: 20_000,
    serverExpectedSatang: 110_500,
    closing: closing && {
      closedAt: '2026-12-24T13:31:00.000Z',
      closedByName: 'นิด',
      countedSatang: 110_500,
      expectedSatang: 110_500,
      reason: null,
      countTimes: 1,
      firstDifferenceSatang: 0,
      ...closing,
    },
    ...change,
  };
}

const OPEN = shiftOf(1, '2026-12-25T00:02:00.000Z', null);
const RECOUNTED = shiftOf(2, '2026-12-24T00:00:00.000Z', {
  countTimes: 2,
  firstDifferenceSatang: -5000,
});
const SHORT = shiftOf(3, '2026-12-23T10:05:00.000Z', {
  closedAt: '2026-12-23T18:20:00.000Z',
  closedByName: 'ก้อย',
  countedSatang: 108_500,
  reason: 'wrong_change',
  firstDifferenceSatang: -2000,
});
const OVER = shiftOf(4, '2026-12-23T00:04:00.000Z', {
  closedAt: '2026-12-23T13:40:00.000Z',
  countedSatang: 111_000,
  reason: 'new_reason',
  firstDifferenceSatang: 500,
});
/** มีบิลเงินสด 50.00 ที่ถูกกัก */
const MISSING = shiftOf(5, '2026-12-22T00:00:00.000Z', {
  closedAt: '2026-12-22T13:00:00.000Z',
  countedSatang: 115_500,
  expectedSatang: 115_500,
});
const REVOKED = shiftOf(6, '2026-12-21T00:00:00.000Z', null, { isDeviceRevoked: true });

const listOf = (shifts: ShiftSummary[], change: Partial<ShiftList> = {}): ShiftList => ({
  from: '2026-12-19',
  to: '2026-12-25',
  readAt: READ_AT,
  shifts,
  openBefore: { count: 0, oldestOpenedAt: null },
  futureShifts: { count: 0, firstOpenedAt: null },
  ...change,
});

const detailOf = (shift: ShiftSummary): ShiftDetail => ({
  readAt: READ_AT,
  shift,
  refunds: [
    {
      id: id(20),
      documentNo: 'V01A-000003',
      receiptNo: 'R01A-000593',
      refundedAt: '2026-12-24T07:10:00.000Z',
      method: 'cash',
      reason: 'wrong_item',
      totalSatang: 6500,
      staffName: 'นิด',
      approverName: 'เจ้าของสมมติ',
    },
  ],
  movements: [
    {
      id: id(30),
      at: '2026-12-24T04:20:00.000Z',
      kind: 'pay_out',
      amountSatang: 20_000,
      reason: 'purchase',
      note: null,
      staffName: 'นิด',
      afterCount: false,
    },
    {
      id: id(31),
      at: '2026-12-24T05:05:00.000Z',
      kind: 'pay_in',
      amountSatang: 10_000,
      reason: 'new_reason',
      note: null,
      staffName: 'นิด',
      afterCount: true,
    },
  ],
});

beforeAll(async () => {
  web = await startWeb();
});
afterAll(() => web?.close());

beforeEach(async () => {
  pageErrors.length = 0;
  api = new FakeApi();
  const shifts = [OPEN, RECOUNTED, SHORT, OVER, MISSING, REVOKED];
  api.shiftList = () => listOf(shifts);
  for (const shift of shifts) api.shiftDetails.set(shift.id, detailOf(shift));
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

const button = (name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const heading = (name: string) => page.getByRole('heading', { name, exact: true });
const text = (value: string) => page.getByText(value, { exact: true });
const rows = () => page.getByRole('list', { name: 'กะ', exact: true }).getByRole('button');
const shot = (name: string) =>
  page.screenshot({ path: `test-results/ui/shift-report-${name}.png`, fullPage: true });
/** ทุกบรรทัดในการ์ดเงินสดตามลำดับบนจอ */
const cashLines = () =>
  page
    .locator('section')
    .filter({ has: heading('เงินสดในลิ้นชัก') })
    .locator('dl > div')
    .evaluateAll((lines) =>
      lines.map((line) => [...line.children].map((part) => part.textContent)),
    );

async function openShifts() {
  api.signInAs('otp');
  await page.goto(web.origin);
  await button('รายงาน').click();
  await button('กะ').click();
  await rows().first().waitFor();
}

const DRAWER = [
  ['เงินทอนตั้งต้น', '1,000.00'],
  ['ขายเงินสด', '270.00'],
  ['คืนเงินสด', '−65.00'],
  ['เงินเข้า', '100.00'],
  ['เงินออก', '−200.00'],
];

describe('รายการกะ', () => {
  it('เห็นผลของทุกกะ และเงินขาดกับเงินเกินรวมแยกกัน', async () => {
    await openShifts();
    expect(await rows().allTextContents()).toEqual([
      '25 ธ.ค. 07:02 ถึงตอนนี้หน้าร้าน เปิดโดย นิดยังไม่ปิด',
      '24 ธ.ค. 07:00–20:31หน้าร้าน ปิดโดย นิดนับ 2 ครั้ง ครั้งแรกขาด 50.00ครบพอดี',
      '23 ธ.ค. 17:05 – 24 ธ.ค. 01:20หน้าร้าน ปิดโดย ก้อยทอนผิดขาด 20.00',
      '23 ธ.ค. 07:04–20:40หน้าร้าน ปิดโดย นิดสาเหตุอื่นเกิน 5.00',
      '22 ธ.ค. 07:00–20:00หน้าร้าน ปิดโดย นิดยอดไม่ตรงกับบิลที่เซิร์ฟเวอร์มีครบพอดี',
      '21 ธ.ค. 07:00 ถึงตอนนี้หน้าร้าน เปิดโดย นิดยังไม่ปิด',
    ]);
    for (const value of ['4 กะ', '20.00', '5.00']) await text(value).waitFor();
    expect(api.reportQueries.at(-1)).toEqual({ period: 'today' });
    await expectAccessible(page);
    await shot('list');
  });

  it('ไม่มีกะในช่วงนี้ แต่บอกว่ามีกะค้างจากก่อนหน้า', async () => {
    api.shiftList = () =>
      listOf([], { openBefore: { count: 2, oldestOpenedAt: '2026-12-18T01:00:00.000Z' } });
    api.signInAs('otp');
    await page.goto(web.origin);
    await button('รายงาน').click();
    await button('กะ').click();
    await text('ไม่มีกะที่เปิดในช่วงนี้').waitFor();
    await text('มีกะที่ยังไม่ปิดจากก่อนช่วงนี้ 2 กะ เก่าสุดเปิดเมื่อ 18 ธ.ค. 08:00').waitFor();
    await expectAccessible(page);
  });

  it('บอกกะที่ลงวันที่เปิดไว้ในอนาคต และวิธีดู', async () => {
    api.shiftList = () =>
      listOf([OPEN], { futureShifts: { count: 2, firstOpenedAt: '2028-01-29T01:00:00.000Z' } });
    await openShifts();
    await text(
      'มีกะที่ลงวันที่เปิดไว้ในอนาคต 2 กะ เริ่มที่ 29 ม.ค. 2571 08:00 นาฬิกาของเครื่องขายอาจเคยตั้งผิด กด “เลือกวัน” เพื่อดูกะนี้',
    ).waitFor();
    await expectAccessible(page);
    await shot('future');
  });

  it('สลับระหว่างยอดขายกับกะแล้วช่วงเวลายังเป็นช่วงเดิม', async () => {
    await openShifts();
    await button('เลือกวัน').click();
    await page.getByLabel('ตั้งแต่').fill('2026-12-20');
    await button('ดูรายงาน').click();
    await rows().first().waitFor();
    const range = { from: '2026-12-20', to: '2026-12-25' };
    expect(api.reportQueries.at(-1)).toEqual(range);
    const sent = api.reportQueries.length;
    await button('ยอดขาย').click();
    await expect.poll(() => api.reportQueries.length).toBe(sent + 1);
    expect(api.reportQueries.at(-1)).toEqual(range);
    expect(await rows().count()).toBe(0);
  });

  it('เปลี่ยนช่วงแล้วผลของช่วงเดิมที่มาช้าไม่ขึ้นมาทับ', async () => {
    api.shiftList = ({ period }) => listOf(period === 'yesterday' ? [RECOUNTED] : [OPEN, SHORT]);
    await openShifts();
    let release = () => {};
    const until = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.slowReply = { to: 'GET /v1/reports/shifts', until };
    await button('เมื่อวาน').click();
    await text('กำลังโหลด').waitFor();
    expect(await rows().count()).toBe(0);
    await expect.poll(() => api.reportQueries.at(-1)).toEqual({ period: 'yesterday' });
    api.slowReply = null;
    await button('7 วัน').click();
    await rows().first().waitFor();
    const late = page.waitForResponse(/period=yesterday/);
    release();
    await late;
    await page.waitForTimeout(100);
    expect(await rows().count()).toBe(2);
  });

  it('ไม่มีเน็ตแล้วบอกเหตุผล ลองใหม่ได้ และไม่มียอดค้าง', async () => {
    await openShifts();
    api.online = false;
    await button('อัปเดตยอด').click();
    await text('ดูรายงานได้เมื่อมีเน็ต').waitFor();
    expect(await rows().count()).toBe(0);
    api.online = true;
    await button('ลองใหม่').click();
    await rows().first().waitFor();
  });
});

describe('รายละเอียดกะ', () => {
  it('ที่มาของยอดบวกกันได้ลงตัว พร้อมยอดขาย คืนเงิน และเงินเข้า-ออก', async () => {
    await openShifts();
    await rows().nth(1).click();
    await heading('กะ 24 ธ.ค. 07:00–20:31').waitFor();
    expect(await cashLines()).toEqual([
      ...DRAWER,
      ['ควรมี', '1,105.00'],
      ['นับได้', '1,105.00'],
      ['ผล', 'ครบพอดี'],
    ]);
    await text('นับ 2 ครั้ง ครั้งแรกขาด 50.00').waitFor();
    for (const name of ['ขาย 6 บิล 420.00', 'คืนเงิน 1 ใบ −65.00', 'เงินเข้า-ออก 2 รายการ']) {
      await heading(name).waitFor();
    }
    await text('V01A-000003 จาก R01A-000593').waitFor();
    await text('เงินเข้า: อื่น ๆ').waitFor();
    await text('บันทึกหลังเห็นผลการนับ').waitFor();
    await expectAccessible(page);
    await shot('detail');
  });

  it('ยอดที่เซิร์ฟเวอร์ยังไม่มีเป็นหนึ่งบรรทัด และบอกว่าไปดูที่ไหน', async () => {
    await openShifts();
    await rows().nth(4).click();
    await text('ยอดไม่ตรงกับบิลที่เซิร์ฟเวอร์มี').waitFor();
    await text('ต่างกัน 50.00 มักเกิดจากรายการที่รออยู่ในเมนู "บิลที่ต้องตรวจ"').waitFor();
    expect(await cashLines()).toEqual([
      ...DRAWER,
      ['รวมจากบิลที่เซิร์ฟเวอร์มี', '1,105.00'],
      ['ยังไม่อยู่บนเซิร์ฟเวอร์', '50.00'],
      ['ควรมีตอนปิดกะ', '1,155.00'],
      ['นับได้', '1,155.00'],
      ['ผล', 'ครบพอดี'],
    ]);
    await expectAccessible(page);
    await shot('missing');
  });

  it('กะที่ยังไม่ปิดไม่บอกว่าขาดหรือเกิน และบอกเมื่อเครื่องถูกถอด', async () => {
    await openShifts();
    await rows().nth(0).click();
    await text('กะนี้ยังไม่ปิด').waitFor();
    expect(await cashLines()).toEqual([...DRAWER, ['ควรมีถึงตอนนี้', '1,105.00']]);
    await button('กลับไปรายการกะ').click();
    await rows().nth(5).click();
    await text('เครื่องที่เปิดกะนี้ถูกถอดแล้ว').waitFor();
    await expectAccessible(page);
  });

  it('กลับมาแล้วเห็นรายการเดิมที่ตำแหน่งเดิม โดยไม่โหลดใหม่', async () => {
    await openShifts();
    await rows().nth(5).scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(0);
    const sent = api.reportQueries.length;
    await rows().nth(5).click();
    await text('เครื่องที่เปิดกะนี้ถูกถอดแล้ว').waitFor();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await button('กลับไปรายการกะ').click();
    await rows().first().waitFor();
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
    expect(api.reportQueries).toHaveLength(sent);
  });

  it('โหลดไม่สำเร็จยังกลับและลองใหม่ได้ ส่วนสิทธิ์หมดอายุกลับไปหน้าเข้าใช้', async () => {
    await openShifts();
    api.online = false;
    await rows().nth(1).click();
    await text('ดูรายงานได้เมื่อมีเน็ต').waitFor();
    await button('กลับไปรายการกะ').click();
    await rows().nth(1).click();
    await text('ดูรายงานได้เมื่อมีเน็ต').waitFor();
    api.online = true;
    await button('ลองใหม่').click();
    await heading('เงินสดในลิ้นชัก').waitFor();
    await button('กลับไปรายการกะ').click();
    api.me.owner = null;
    await rows().nth(2).click();
    await heading('ใส่เบอร์โทรของเจ้าของร้าน').waitFor();
  });
});

describe.each([
  [360, 'normal'],
  [360, 'large'],
  [600, 'normal'],
  [600, 'large'],
  [1280, 'normal'],
  [1280, 'large'],
] as const)('จอกว้าง %i px ตัวหนังสือแบบ %s', (width, textSize) => {
  it('ไม่ล้นและผ่านตัวตรวจการเข้าถึง ทั้งรายการและรายละเอียด', async () => {
    const huge = shiftOf(
      7,
      '2025-12-24T10:05:00.000Z',
      {
        closedAt: '2025-12-24T18:20:00.000Z',
        closedByName: 'ชื่อพนักงานที่ยาวมากจนต้องขึ้นบรรทัดใหม่',
        countedSatang: 0,
        expectedSatang: 12_345_678_900,
        countTimes: 12,
        firstDifferenceSatang: -12_345_678_900,
      },
      { registerName: 'จุดคิดเงินชั้นสองฝั่งสวนหลังร้าน', totalSatang: 12_345_678_900 },
    );
    api.shiftList = () => listOf([huge, OPEN, RECOUNTED, SHORT, OVER]);
    api.shiftDetails.set(huge.id, detailOf(huge));
    await page.setViewportSize({ width, height: 800 });
    await openShifts();
    await page.evaluate((size) => {
      document.documentElement.dataset.textSize = size;
    }, textSize);
    await expectAccessible(page);
    await shot(`${width}-${textSize}-list`);
    await rows().first().click();
    await heading('เงินสดในลิ้นชัก').waitFor();
    await expectAccessible(page);
    await shot(`${width}-${textSize}-detail`);
  });
});
