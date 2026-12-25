import { readFile } from 'node:fs/promises';
import { addDays, promptpayPayload } from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeApi, smsCode } from './fake-api.ts';
import { expectAccessible, readImage, readQr, startWeb } from './web.ts';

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
  context = await web.browser.newContext({ viewport: { width: 1280, height: 800 } });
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
const heading = (name: string) => page.getByRole('heading', { name, exact: true });
const alert = () => page.getByRole('alert');
const dialog = () => page.getByRole('dialog');
const thai = (date: string) =>
  new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(date));
const calls = (path: string) => api.calls.filter((call) => call.startsWith(path)).length;

async function openOwner() {
  api.signInAs('otp');
  await page.goto(web.origin);
  await button('ค่าสมาชิก').click();
  await heading('ค่าสมาชิก').waitFor();
}
async function openOperator() {
  api.membership.isOperator = true;
  api.signInAs('otp');
  await page.goto(web.origin);
  await heading(`รอตรวจ ${api.membership.notices.length} รายการ`).waitFor();
}
async function notify() {
  await button('จ่ายด้วยพร้อมเพย์').click();
  await button('โอนแล้ว แจ้งทีมงาน').click();
  await field('ชื่อบัญชีที่ใช้โอน').fill('ผู้โอนสมมติ');
  await button('ส่งให้ทีมงานตรวจ').click();
}
const addNotice = (transferredAt = new Date().toISOString()) =>
  api.membership.notices.push({
    id: crypto.randomUUID(),
    plan: 'month',
    amountSatang: 12_300,
    payerName: 'ผู้โอนสมมติ',
    transferredAt,
    createdAt: new Date().toISOString(),
    status: 'pending',
    rejectReason: null,
  });

const SCREENS = [360, 600, 1280].flatMap((width) =>
  (['normal', 'large'] as const).map((size) => ({ width, size })),
);
describe.each(SCREENS)('จอ $width px ตัวหนังสือ $size', ({ width, size }) => {
  let shots = 0;
  beforeEach(async () => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
  });
  async function look(name: string) {
    await page.evaluate((text) => {
      document.documentElement.dataset.textSize = text;
      return document.fonts.ready;
    }, size);
    await expectAccessible(page);
    const order = String(++shots).padStart(2, '0');
    await page.screenshot({
      path: `test-results/ui/membership-${width}-${size}-${order}-${name}.png`,
      fullPage: true,
    });
  }

  it('เจ้าของจ่ายด้วย QR ที่ยอดตรง แจ้งโอน และทีมงานยืนยัน', async () => {
    const { membership } = api;
    await openOwner();
    await page.getByText('เหลืออีก 5 วัน').waitFor();
    await look('owner-home');
    await button(/^1 ปี/).click();
    await button('จ่ายด้วยพร้อมเพย์').click();
    const qr = page.getByRole('img', { name: 'QR พร้อมเพย์ 1,234.00 บาท' });
    expect(await readQr(qr)).toBe(promptpayPayload('0812345678', 123_400));
    await look('owner-pay');
    await button('โอนแล้ว แจ้งทีมงาน').click();
    await button('ส่งให้ทีมงานตรวจ').click();
    await page.getByText('กรุณาใส่ชื่อบัญชีที่ใช้โอน').waitFor();
    await look('owner-notify');
    await field('ชื่อบัญชีที่ใช้โอน').fill('ผู้โอนสมมติ');
    await field('โอนเมื่อ').fill('2026-12-25T09:30');
    await button('ส่งให้ทีมงานตรวจ').click();
    await page.getByText('รอทีมงานตรวจเงินเข้า').waitFor();
    await page.getByText(`ทดลองใช้ได้ถึง ${thai(membership.entitlement.paidUntil)}`).waitFor();
    expect(membership.notices).toMatchObject([
      { plan: 'year', amountSatang: 123_400, transferredAt: '2026-12-25T02:30:00.000Z' },
    ]);
    await look('owner-pending');

    await openOperator();
    await look('operator-list');
    await button(/^ร้านสมมติ โอนจาก/).click();
    await button('เงินเข้าแล้ว ต่ออายุ').waitFor();
    await look('operator-shop');
    const trialEnd = membership.entitlement.paidUntil;
    await button('เงินเข้าแล้ว ต่ออายุ').click();
    await page.getByRole('status').getByText('ต่ออายุแล้ว ใช้ได้ถึง').waitFor();
    expect(membership.entitlement.paidUntil > trialEnd).toBe(true);
    await button('ยกเลิกรายการนี้').click();
    await page.getByText('เจ้าของร้านจะเห็นข้อความนี้').waitFor();
    await look('operator-void');
    await field('เหตุผล').fill('กดผิดร้าน');
    await button('ยกเลิกการจ่าย').click();
    await page.getByText('เพราะ กดผิดร้าน').waitFor();
    await look('operator-voided');
    await button('บันทึกการจ่ายหรือเพิ่มวันเอง').click();
    await look('operator-record');
  });
});

describe('เจ้าของ', () => {
  it('ภาพ QR ที่บันทึกสแกนได้ยอดเดียวกับบนจอ', async () => {
    await openOwner();
    await button('จ่ายด้วยพร้อมเพย์').click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      button('บันทึกรูป QR').click(),
    ]);
    const image = await readFile(await download.path());
    expect(await readImage(page, image)).toBe(promptpayPayload('0812345678', 12_300));
  });

  it('เน็ตหลุดหลังส่ง กดซ้ำได้รายการเดียว', async () => {
    await openOwner();
    api.loseReplyTo = 'POST /v1/shop/membership/notices';
    await notify();
    await alert().getByText('ต่อเซิร์ฟเวอร์ไม่ได้').waitFor();
    await button('ส่งให้ทีมงานตรวจ').click();
    await page.getByText('รอทีมงานตรวจเงินเข้า').waitFor();
    expect(calls('POST /v1/shop/membership/notices')).toBe(2);
    expect(api.membership.notices).toHaveLength(1);
  });

  it('แจ้งแล้วไม่ได้คำตอบแล้วย้อนกลับ เห็นว่ารอตรวจและไม่ถูกชวนให้โอนซ้ำ', async () => {
    await openOwner();
    api.loseReplyTo = 'POST /v1/shop/membership/notices';
    await notify();
    await alert().getByText('ต่อเซิร์ฟเวอร์ไม่ได้').waitFor();
    await button('ย้อนกลับ').click();
    await page.getByText('รอทีมงานตรวจเงินเข้า').waitFor();
    expect(await button('จ่ายด้วยพร้อมเพย์').count()).toBe(0);
  });

  it('มีรายการที่แจ้งจากเครื่องอื่นแล้ว แจ้งซ้ำไม่ได้และเห็นรายการนั้น', async () => {
    await openOwner();
    api.overrides.set(
      'POST /v1/shop/membership/notices',
      FakeApi.refuse(409, 'notice_pending', 'มีรายการที่รอทีมงานตรวจอยู่แล้ว ไม่ต้องแจ้งซ้ำ'),
    );
    addNotice();
    await notify();
    await page.getByText('รอทีมงานตรวจเงินเข้า').waitFor();
    expect(api.membership.notices).toHaveLength(1);
  });

  it('ทีมงานไม่พบเงิน เห็นเหตุผลและแจ้งใหม่ได้', async () => {
    addNotice();
    await openOwner();
    const [notice] = api.membership.notices;
    if (!notice) throw new Error('ไม่มีรายการ');
    notice.status = 'rejected';
    notice.rejectReason = 'ยอดไม่ตรง';
    await button('ดูผลล่าสุด').click();
    await alert().getByText('ยอดไม่ตรง').waitFor();
    await notify();
    await page.getByText('รอทีมงานตรวจเงินเข้า').waitFor();
  });

  it('ยกเลิกการแจ้งได้ แต่ถ้าทีมงานตรวจเสร็จก่อน เห็นผลล่าสุด', async () => {
    addNotice();
    await openOwner();
    const cancel = async () => {
      await button('ยกเลิกการแจ้งนี้').click();
      await dialog().getByRole('button', { name: 'ยกเลิกการแจ้ง' }).click();
    };
    await cancel();
    await button('จ่ายด้วยพร้อมเพย์').waitFor();
    await notify();
    const [, second] = api.membership.notices;
    if (!second) throw new Error('ไม่มีรายการ');
    await button('ยกเลิกการแจ้งนี้').waitFor();
    second.status = 'confirmed';
    await cancel();
    await alert().getByText('ทีมงานตรวจรายการนี้แล้ว').waitFor();
    await button('จ่ายด้วยพร้อมเพย์').waitFor();
  });

  it('หมดอายุแล้วบอกวันสุดท้ายที่ขายได้ และยังไม่เปิดรับจ่ายให้ติดต่อทีมงาน', async () => {
    const { membership } = api;
    membership.entitlement.paidUntil = addDays(membership.today, -1);
    membership.offer = null;
    await openOwner();
    await alert()
      .getByText(`ขายต่อได้ถึง ${thai(addDays(membership.today, 6))}`)
      .waitFor();
    await page.getByText('ยังไม่เปิดรับจ่ายในแอป').waitFor();
    expect(await button('จ่ายด้วยพร้อมเพย์').count()).toBe(0);
  });

  it('โหลดไม่สำเร็จแล้วลองใหม่ได้', async () => {
    api.signInAs('otp');
    await page.goto(web.origin);
    await button('ค่าสมาชิก').waitFor();
    api.online = false;
    await button('ค่าสมาชิก').click();
    await alert().getByText('ต่อเซิร์ฟเวอร์ไม่ได้').waitFor();
    api.online = true;
    await button('ลองใหม่').click();
    await button('จ่ายด้วยพร้อมเพย์').waitFor();
  });
});

describe('ทีมงาน', () => {
  it('แจ้งว่าไม่พบเงินต้องใส่เหตุผล', async () => {
    addNotice();
    await openOperator();
    await button(/^ร้านสมมติ โอนจาก/).click();
    await button('ไม่พบเงิน แจ้งกลับร้าน').click();
    await button('แจ้งกลับร้าน').click();
    await page.getByText('กรุณาใส่เหตุผล').waitFor();
    await field('เหตุผล').fill('ยังไม่มีเงินเข้า');
    await button('แจ้งกลับร้าน').click();
    await page.getByRole('status').getByText('แจ้งกลับร้านแล้ว').waitFor();
    expect(api.membership.notices).toMatchObject([
      { status: 'rejected', rejectReason: 'ยังไม่มีเงินเข้า' },
    ]);
  });

  it('บันทึกเงินสดและเพิ่มวันฟรีเอง โดยเตือนเมื่ออาจเป็นเงินก้อนเดียวกับที่แจ้ง', async () => {
    const { membership } = api;
    addNotice(new Date(Date.now() - 60_000).toISOString());
    await openOperator();
    await button(/^ร้านสมมติ โอนจาก/).click();
    await button('บันทึกการจ่ายหรือเพิ่มวันเอง').click();
    await dialog().getByText('ร้านจะได้วันสองครั้ง').waitFor();
    await button('เงินสด').click();
    await button('บันทึก').click();
    await page.getByText('ใส่ยอดเป็นตัวเลขที่มากกว่า 0').waitFor();
    await field('ยอดที่ได้รับ').fill('123');
    await field('หมายเหตุ').fill('จ่ายหน้าร้าน');
    await button('บันทึก').click();
    await alert().getByText('ตรวจว่าไม่ใช่เงินก้อนเดียวกันก่อนยืนยัน').waitFor();

    const before = membership.entitlement.paidUntil;
    await button('บันทึกการจ่ายหรือเพิ่มวันเอง').click();
    await button('เพิ่มวันฟรี').click();
    await field('หมายเหตุ').fill('ชดเชย');
    await button('บันทึก').click();
    await page.getByText('ใส่จำนวนวัน 1 ถึง 366').waitFor();
    await field('จำนวนวัน').fill('3');
    await button('บันทึก').click();
    await page.getByText('หมายเหตุ: ชดเชย').waitFor();
    expect(membership.entitlement.paidUntil).toBe(addDays(before, 3));
    expect(membership.payments).toMatchObject([
      { method: 'free', amountSatang: 0 },
      { method: 'cash', amountSatang: 12_300 },
    ]);
  });

  it.each([80, 250])('แตะร้านซ้ำห่างกัน %i ms ไม่ไปโดนปุ่มยืนยันเงิน', async (gap) => {
    await page.setViewportSize({ width: 360, height: 740 });
    addNotice();
    await openOperator();
    const row = button(/^ร้านสมมติ โอนจาก/);
    await row.click();
    const target = await button('เงินเข้าแล้ว ต่ออายุ').boundingBox();
    await button('ย้อนกลับ').click();
    await row.waitFor();
    // ดันแถวให้อยู่ตรงกับปุ่มของหน้าถัดไป เหมือนตอนมีหลายรายการ
    const place = await row.boundingBox();
    if (!target || !place) throw new Error('ไม่เห็นปุ่ม');
    await page.locator('main').evaluate((main, top) => {
      const style = document.createElement('style');
      style.textContent = `main:has(form) { padding-top: ${top}px }`;
      main.ownerDocument.head.append(style);
    }, target.y - place.y);
    const y = target.y + target.height / 2;
    await page.mouse.click(180, y);
    await page.waitForTimeout(gap);
    await page.mouse.click(180, y);
    await button('เงินเข้าแล้ว ต่ออายุ').waitFor();
    await page.waitForTimeout(600);
    expect(calls('POST /v1/operator')).toBe(0);
    await page.mouse.click(180, y);
    await page.getByRole('status').getByText('ต่ออายุแล้ว').waitFor();
  });

  it('บันทึกเองแล้วไม่ได้คำตอบ ต้องเห็นข้อมูลล่าสุดก่อนบันทึกอีก', async () => {
    await openOperator();
    await button(/^ร้านสมมติ ทดลอง/).click();
    await button('บันทึกการจ่ายหรือเพิ่มวันเอง').click();
    await field('ยอดที่ได้รับ').fill('123');
    await field('หมายเหตุ').fill('จ่ายหน้าร้าน');
    api.loseReplyTo = 'POST /v1/operator/shops/';
    await button('บันทึก').click();
    await alert().getByText('ต่อเซิร์ฟเวอร์ไม่ได้').waitFor();
    expect(await button('บันทึกการจ่ายหรือเพิ่มวันเอง').count()).toBe(0);
    await button('ลองใหม่').click();
    await page.getByText('หมายเหตุ: จ่ายหน้าร้าน').waitFor();
    expect(api.membership.payments).toHaveLength(1);
  });

  it('ร้านแจ้งช้ากว่าที่ทีมงานบันทึกเอง ยังเตือนก่อนยืนยัน', async () => {
    const { membership } = api;
    addNotice(new Date(Date.now() - 60_000).toISOString());
    await openOperator();
    await button(/^ร้านสมมติ โอนจาก/).click();
    await button('เงินเข้าแล้ว ต่ออายุ').click();
    await page.getByRole('status').getByText('ต่ออายุแล้ว').waitFor();
    addNotice(new Date(Date.now() + 1000).toISOString());
    await button('ย้อนกลับ').click();
    await button(/^ร้านสมมติ โอนจาก/).click();
    await alert().getByText('ตรวจว่าไม่ใช่เงินก้อนเดียวกันก่อนยืนยัน').waitFor();
    expect(membership.payments).toHaveLength(1);
  });

  it('ร้านยกเลิกก่อนกดยืนยัน บอกเหตุผลและไม่ต่ออายุ', async () => {
    addNotice();
    await openOperator();
    await button(/^ร้านสมมติ โอนจาก/).click();
    await button('เงินเข้าแล้ว ต่ออายุ').waitFor();
    const [notice] = api.membership.notices;
    if (notice) notice.status = 'cancelled';
    await button('เงินเข้าแล้ว ต่ออายุ').click();
    await alert().getByText('ร้านยกเลิกรายการนี้แล้ว').waitFor();
    await button('เงินเข้าแล้ว ต่ออายุ').waitFor({ state: 'detached' });
    expect(api.membership.payments).toEqual([]);
    await button('บันทึกการจ่ายหรือเพิ่มวันเอง').click();
    expect(await dialog().getByRole('alert').count(), 'หน้าต่างใหม่ไม่มีข้อผิดพลาดเก่า').toBe(0);
  });

  it('ยืนยันเบอร์ไว้นานแล้ว ขอรหัสใหม่แล้วทำต่อ', async () => {
    api.overrides.set(
      'GET /v1/operator/memberships',
      FakeApi.refuse(403, 'otp_required', 'เรื่องนี้ต้องยืนยันด้วยรหัสทาง SMS'),
    );
    api.membership.isOperator = true;
    api.signInAs('otp');
    await page.goto(web.origin);
    await heading('ยืนยันว่าเป็นทีมงาน').waitFor();
    api.overrides.clear();
    await field('เบอร์โทร').fill('0812345678');
    await button('ส่งรหัสทาง SMS').click();
    await field('รหัสจาก SMS').fill(smsCode);
    await button('ไปต่อ').click();
    await heading('รอตรวจ 0 รายการ').waitFor();
  });

  it('ค้นชื่อร้าน กลับมาแล้วผลเดิมยังอยู่ และไปร้านของตัวเองได้', async () => {
    await openOperator();
    await field('ค้นชื่อร้าน').fill('ไม่มีชื่อนี้');
    await button('ค้นหาร้าน').click();
    await page.getByText('ไม่มีร้านในรายการนี้').waitFor();
    await field('ค้นชื่อร้าน').fill('สมมติ');
    await button('ค้นหาร้าน').click();
    await button(/^ร้านสมมติ ทดลอง/).click();
    await heading('ร้านสมมติ').waitFor();
    await button('ย้อนกลับ').click();
    await heading('ผลการค้นหา “สมมติ”').waitFor();
    await button('เปิดร้าน ร้านสมมติ').click();
    await heading('เครื่องขาย').waitFor();
    await button('กลับหน้าทีมงาน').click();
    await heading('รอตรวจ 0 รายการ').waitFor();
  });

  it('เจ้าของทั่วไปไม่เห็นหน้าทีมงาน', async () => {
    await openOwner();
    expect(await page.getByText('หน้าของทีมงาน').count()).toBe(0);
    expect(calls('GET /v1/operator')).toBe(0);
  });
});
