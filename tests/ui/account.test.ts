import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type AuditLog, promptpayPayload } from '@pos/core';
import type { BrowserContext, Locator, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeApi, pairingCode, smsCode } from './fake-api.ts';
import { expectAccessible, readQr, startBuiltWeb, startWeb } from './web.ts';

type Sync = typeof import('../../apps/web/src/sync/index.ts');
type SaleTestData = typeof import('../../apps/web/src/sale-test-data.ts');
declare global {
  var approvalResults: (import('../../apps/web/src/account/index.ts').Approval | null)[];
  var sourceModules: Sync & Pick<SaleTestData, 'shopData' | 'skipOpenShift'>;
}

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
  await openPage();
});
afterEach(async () => {
  await context.close();
  expect(pageErrors).toEqual([]);
});

/** ปิดแล้วเปิดแอปใหม่ ข้อมูลในเครื่องยังอยู่ */
async function openPage() {
  await page?.close();
  page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error));
}
const open = () => page.goto(web.origin);

const button = (name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const field = (label: string) => page.getByLabel(label, { exact: true });
const heading = (name: string) => page.getByRole('heading', { name, exact: true });
const alert = () => page.getByRole('alert');

async function signIn(code = smsCode) {
  await field('เบอร์โทร').fill('0812345678');
  await button('ส่งรหัสทาง SMS').click();
  await field('รหัสจาก SMS').fill(code);
  await button('ไปต่อ').click();
}
async function fillNewPin(length: number, pin: string, again = pin) {
  await field(`PIN ใหม่ ${length} หลัก`).fill(pin);
  await field('ใส่ PIN ใหม่อีกครั้ง').fill(again);
}
async function typePin(pin: string) {
  for (const digit of pin) await button(digit).click();
}
async function pair() {
  await field('รหัสจับคู่ 8 หลัก').fill(pairingCode);
  await button('จับคู่เครื่อง').click();
}
async function openEnrolled(origin = web.origin) {
  api.staff.push({
    id: '00000000-0000-4000-8000-000000000012',
    name: 'ฝน',
    role: 'cashier',
    pin: '7316',
  });
  await page.goto(origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await pair();
  await heading('ใครกำลังขาย').waitFor();
}
/** หน้าที่ขออนุมัติบนเครื่องที่จับคู่แล้ว */
async function openApproval() {
  await openEnrolled();
  await page.addScriptTag({ type: 'module', url: `/@fs${harness}` });
  await button('ขออนุมัติ').waitFor();
}
const harness = fileURLToPath(new URL('approval-harness.tsx', import.meta.url));
/** ผลของทุกครั้งที่ขออนุมัติ */
const approvals = () => page.evaluate(() => globalThis.approvalResults);
const bangkokDay = (daysAgo: number) =>
  new Date(Date.now() + 7 * 3_600_000 - daysAgo * 86_400_000).toISOString().slice(0, 10);

function auditLogs(): AuditLog[] {
  const seller = { id: '00000000-0000-4000-8000-000000000012', name: 'ฝน' };
  const base = { actor: seller, approver: null, before: null, after: null };
  const occurredAt = new Date(Date.now() - 3_600_000).toISOString();
  const receivedAt = new Date().toISOString();
  const discount = { receiptNo: 'R01A-000571', discountSatang: 2400, needsApproval: true };
  const special = [
    { action: 'order.discount', after: discount, receivedAt },
    { action: 'loan.create' },
  ];
  return Array.from({ length: 55 }, (_, index) => ({
    ...base,
    action: 'staff.create',
    after: { name: `คนที่ ${index}` },
    id: randomUUID(),
    occurredAt,
    receivedAt: occurredAt,
    ...special[index],
  }));
}
/** เพดานที่เครื่องเก็บไว้ใช้ตอนไม่มีเน็ต */
const storedCap = () =>
  inDeviceStore('return (await deviceStore.access()).profile?.shop.discountCapBp;');
/** ใช้ข้อความ เพราะ Vitest แปลงคำสั่ง import ในฟังก์ชันให้เบราว์เซอร์อ่านไม่ได้ */
function inDeviceStore(code: string): Promise<unknown> {
  return page.evaluate(`(async () => {
    const { deviceStore } = await import('/src/account/device-store.ts');
    ${code}
  })()`);
}

const databases = () =>
  page.evaluate(async () => (await indexedDB.databases()).map(({ name }) => name));

describe.each([360, 1280])('จอกว้าง %i px', (width) => {
  let shots = 0;
  beforeEach(async () => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
  });
  async function look(name: string) {
    await page.evaluate(() => document.fonts.ready);
    await expectAccessible(page);
    const order = String(++shots).padStart(2, '0');
    await page.screenshot({
      path: `test-results/ui/account-${width}-${order}-${name}.png`,
      fullPage: true,
    });
  }

  it('สมัคร สร้างร้าน เลือกขายด้วยเครื่องนี้ แล้วใส่ PIN', async () => {
    await open();
    await heading('ใส่เบอร์โทรของเจ้าของร้าน').waitFor();
    await look('phone');
    await field('เบอร์โทร').fill('021234567');
    await button('ส่งรหัสทาง SMS').click();
    await page.getByText('ใส่เบอร์มือถือ 10 หลัก').waitFor();
    expect(api.calls).not.toContain('POST /v1/auth/otp');

    await signIn('000000');
    await alert().getByText('รหัสไม่ถูกต้อง').waitFor();
    await look('code');
    await field('รหัสจาก SMS').fill(smsCode);
    await button('ไปต่อ').click();

    await heading('ร้านของคุณ').waitFor();
    await button('ไปต่อ').click();
    await page.getByText('กรุณาใส่ชื่อ').waitFor();
    await field('ชื่อร้าน').fill('ร้านกาแฟตัวอย่าง');
    await button(/^ค้าปลีก/).click();
    await look('shop');
    await button('ไปต่อ').click();

    await button(/^จด VAT แล้ว/).click();
    await field('ชื่อผู้เสียภาษี').fill('บริษัท ตัวอย่าง จำกัด');
    await field('เลขประจำตัวผู้เสียภาษี 13 หลัก').fill('1234567890120');
    await field('ที่อยู่ตามใบทะเบียน').fill('ที่อยู่ตัวอย่าง');
    await button('ไปต่อ').click();
    await page.getByText('เลขประจำตัวผู้เสียภาษีไม่ถูกต้อง').waitFor();
    await look('vat');
    await field('เลขประจำตัวผู้เสียภาษี 13 หลัก').fill('1-2345-67890-12-1');
    await button('ไปต่อ').click();

    await field('ชื่อที่แสดงบนเครื่องขาย').fill('เจ้าของสมมติ');
    await field('ชื่อ-นามสกุลตามบัตรประชาชน').fill('สมมติ ตัวอย่าง');
    await fillNewPin(6, '123456');
    await button('สร้างร้าน').click();
    await page.getByText('เลขซ้ำหรือเลขเรียงเดาง่ายเกินไป').waitFor();
    await fillNewPin(6, '482915', '482916');
    await button('สร้างร้าน').click();
    await page.getByText('PIN สองช่องไม่ตรงกัน').waitFor();
    await look('owner-pin');
    await fillNewPin(6, '482915');
    await button('สร้างร้าน').click();

    await heading('ร้านพร้อมแล้ว จะขายด้วยเครื่องไหน').waitFor();
    await look('choose-device');
    await button('ขายด้วยเครื่องนี้').click();
    await heading('ร้านกาแฟตัวอย่าง').waitFor();
    await look('lock');
    await typePin('482915');
    await heading('เครื่องขาย').waitFor();
    await page.getByText('Chrome (เครื่องนี้)').waitFor();
    await look('devices');
  });

  it('ร้านที่ไม่จด VAT ใส่เลขผู้เสียภาษีตอนสมัครได้ หรือข้ามไปก่อน', async () => {
    const taxId = field('เลขประจำตัวผู้เสียภาษี 13 หลัก (ใส่ทีหลังได้)');
    await open();
    await signIn();
    await field('ชื่อร้าน').fill('ร้านกาแฟตัวอย่าง');
    await button('ไปต่อ').click();
    await page.getByText('เลขนี้จะพิมพ์บนใบเสร็จทุกใบ').waitFor();
    await taxId.fill('1234567890120');
    await button('ไปต่อ').click();
    await page.getByText('เลขประจำตัวผู้เสียภาษีไม่ถูกต้อง').waitFor();
    await look('no-vat-tax-id');

    await taxId.fill('');
    await button('ไปต่อ').click();
    await field('ชื่อที่แสดงบนเครื่องขาย').waitFor();
    await button('ย้อนกลับ').click();
    await taxId.fill('1-2345-67890-12-1');
    // สลับไปมาแล้วเลขที่พิมพ์ไว้ยังอยู่
    await button(/^จด VAT แล้ว/).click();
    await button(/^ยังไม่จด VAT/).click();
    expect(await taxId.inputValue()).toBe('1-2345-67890-12-1');
    await button('ไปต่อ').click();
    await field('ชื่อที่แสดงบนเครื่องขาย').fill('เจ้าของสมมติ');
    await field('ชื่อ-นามสกุลตามบัตรประชาชน').fill('สมมติ ตัวอย่าง');
    await fillNewPin(6, '482915');
    await button('สร้างร้าน').click();
    await heading('ร้านพร้อมแล้ว จะขายด้วยเครื่องไหน').waitFor();
    expect(api.taxProfile).toEqual({ vatRegistered: false, taxId: '1234567890121' });
  });

  it('ใส่ เปลี่ยน และเอาเลขผู้เสียภาษีออก ต้องยืนยันด้วย SMS', async () => {
    await openEnrolled();
    await typePin('482915');
    await button('ร้าน').click();
    const missing = page.getByText('ใบเสร็จยังไม่มีเลขผู้เสียภาษี');
    const taxId = field('เลขประจำตัวผู้เสียภาษี 13 หลัก');
    await missing.waitFor();
    await page.getByText('เลขนี้จะพิมพ์บนใบเสร็จทุกใบ').waitFor();
    await taxId.fill('1234567890120');
    await button('บันทึก').click();
    await page.getByText('เลขประจำตัวผู้เสียภาษีไม่ถูกต้อง').waitFor();
    expect(api.calls).not.toContain('PUT /v1/shop/tax-profile');
    await look('tax-id-form');

    await taxId.fill('1-2345-67890-12-1');
    await button('บันทึก').click();
    await heading('ยืนยันว่าเป็นเจ้าของ').waitFor();
    expect(api.taxProfile.taxId).toBeNull();
    await signIn();
    await page.getByText('1234567890121', { exact: true }).waitFor();
    expect(await missing.count()).toBe(0);
    await look('tax-id-saved');

    // บันทึกแล้วแต่คำตอบหาย กดไม่เปลี่ยนต้องเห็นเลขที่เซิร์ฟเวอร์ใช้จริง
    await button('เปลี่ยน').click();
    await taxId.fill('0000000000001');
    api.loseReplyTo = 'PUT /v1/shop/tax-profile';
    await button('บันทึก').click();
    await alert().waitFor();
    await button('ไม่เปลี่ยน').click();
    await page.getByText('0000000000001', { exact: true }).waitFor();

    await button('เอาเลขออก').click();
    await look('tax-id-remove');
    await page.getByRole('dialog').getByRole('button', { name: 'เอาเลขออก' }).click();
    await missing.waitFor();
    expect(api.taxProfile.taxId).toBeNull();
  });

  it('แก้ชื่อร้านต้องยืนยันด้วย SMS แล้วหัวแอปและหน้าใส่ PIN ใช้ชื่อใหม่', async () => {
    await openEnrolled();
    await typePin('482915');
    await button('ร้าน').click();
    await button('เปลี่ยนชื่อ').click();
    const name = field('ชื่อร้าน');
    expect(await name.inputValue()).toBe('ร้านสมมติ');
    expect(await page.getByText('ร้านที่จด VAT ต้องแจ้ง').count()).toBe(0);
    for (const wrong of ['  ', 'ก'.repeat(121)]) {
      await name.fill(wrong);
      await button('บันทึกชื่อ').click();
      await page.getByText(wrong.trim() ? 'ชื่อยาวเกินไป' : 'กรุณาใส่ชื่อ').waitFor();
    }
    expect(api.calls).not.toContain('PUT /v1/shop/name');
    await name.fill('ร้านชื่อใหม่');
    await button('บันทึกชื่อ').click();
    await heading('ยืนยันว่าเป็นเจ้าของ').waitFor();
    expect(api.shopName).toBe('ร้านสมมติ');
    await signIn();
    await button('เปลี่ยนชื่อ').waitFor();
    await page.getByRole('banner').getByText('ร้านชื่อใหม่').waitFor();
    await look('shop-name-saved');

    // บันทึกแล้วแต่คำตอบหาย กดไม่เปลี่ยนต้องเห็นชื่อที่เซิร์ฟเวอร์ใช้จริง
    await button('เปลี่ยนชื่อ').click();
    await name.fill('ร้านชื่อที่สาม');
    api.loseReplyTo = 'PUT /v1/shop/name';
    await button('บันทึกชื่อ').click();
    await alert().waitFor();
    await button('ไม่เปลี่ยนชื่อ').click();
    await page.getByRole('main').getByText('ร้านชื่อที่สาม', { exact: true }).waitFor();
    await page.getByRole('banner').getByText('ร้านชื่อที่สาม').waitFor();
    await button('เปลี่ยนคนขาย').click();
    await heading('ร้านชื่อที่สาม').waitFor();
  });

  it('แก้ชื่อร้านที่จด VAT จากมือถือเจ้าของ มีคำเตือนให้แจ้งสรรพากร', async () => {
    api.taxProfile = { vatRegistered: true, taxId: '1234567890121' };
    api.signInAs('otp');
    await open();
    await button('ร้าน').click();
    await button('เปลี่ยนชื่อ').click();
    await page.getByText('ร้านที่จด VAT ต้องแจ้ง').waitFor();
    await field('ชื่อร้าน').fill('ร้านชื่อใหม่');
    await button('บันทึกชื่อ').click();
    await page.getByRole('banner').getByText('ร้านชื่อใหม่').waitFor();
  });

  it('คำตอบตอนบันทึกชื่อหายและโหลดซ้ำไม่ได้ กดลองใหม่แล้วหัวแอปใช้ชื่อที่บันทึกจริง', async () => {
    api.signInAs('otp');
    await open();
    await button('ร้าน').click();
    await button('เปลี่ยนชื่อ').click();
    await field('ชื่อร้าน').fill('ร้านชื่อใหม่');
    api.loseReplyTo = 'PUT /v1/shop/name';
    await button('บันทึกชื่อ').click();
    await alert().waitFor();
    api.online = false;
    await button('ไม่เปลี่ยนชื่อ').click();
    await button('ลองใหม่').waitFor();
    api.online = true;
    await button('ลองใหม่').click();
    await page.getByRole('banner').getByText('ร้านชื่อใหม่').waitFor();
  });

  it('ร้านที่จด VAT เห็นเลขแต่แก้จากแท็บร้านไม่ได้', async () => {
    api.taxProfile = { vatRegistered: true, taxId: '1234567890121' };
    await openEnrolled();
    await typePin('482915');
    await button('ร้าน').click();
    await page.getByText('1234567890121', { exact: true }).waitFor();
    for (const name of ['เปลี่ยน', 'เอาเลขออก', 'บันทึก']) expect(await button(name).count()).toBe(0);
  });

  it('จับคู่เครื่องที่สอง และเครื่องที่ถูกถอด', async () => {
    await open();
    await button('จับคู่เครื่องนี้กับร้าน').click();
    await field('รหัสจับคู่ 8 หลัก').fill('0000-0000');
    await button('จับคู่เครื่อง').click();
    await alert().getByText('รหัสไม่ถูกต้องหรือหมดอายุ').waitFor();
    await look('pair');
    await field('รหัสจับคู่ 8 หลัก').fill(pairingCode);
    expect(await field('รหัสจับคู่ 8 หลัก').inputValue()).toBe('4729-6135');
    await button('จับคู่เครื่อง').click();
    await heading('ใครกำลังขาย').waitFor();

    if (api.me.device) api.me.device.status = 'revoked';
    await openPage();
    await page.setViewportSize({ width, height: 800 });
    await open();
    await heading('เครื่องนี้ถูกถอดออกจากร้านแล้ว').waitFor();
    await look('revoked');
    await button('ใส่รหัสจับคู่ใหม่').click();
    await heading('จับคู่เครื่องนี้กับร้าน').waitFor();
  });

  it('ลืม PIN เจ้าของแล้วตั้งใหม่ด้วย SMS', async () => {
    await openEnrolled();
    await button('ลืม PIN').click();
    await signIn();
    await fillNewPin(6, '937104');
    await look('forgot-pin');
    await button('ตั้ง PIN ใหม่').click();
    await button('กลับไปใส่ PIN').click();
    await typePin('937104');
    await heading('เครื่องขาย').waitFor();
  });

  it('พนักงาน: เพิ่ม เปลี่ยน PIN และเลิกใช้', async () => {
    await openEnrolled();
    await typePin('482915');
    await button('พนักงาน').click();
    await button('เพิ่มพนักงาน').click();
    await field('ชื่อที่ใช้เรียก').fill('นก');
    await fillNewPin(4, '5082');
    await look('add-staff');
    await button('บันทึก').click();
    await heading('นก').waitFor();
    await look('staff');

    // คนใหม่เข้าใช้เครื่องนี้ได้ทันที
    await button('เปลี่ยนคนขาย').click();
    await button(/^นก/).click();
    await typePin('5082');
    await page.getByText('จุดคิดเงิน 1: นก (คนขาย)').waitFor();
    const menu = page.getByRole('navigation').getByRole('button');
    expect(await menu.allInnerTexts()).toEqual(['ขาย', 'บิล', 'สินค้า', 'กะ']);
    await look('cashier');

    await button('เปลี่ยนคนขาย').click();
    await button(/^เจ้าของสมมติ/).click();
    await typePin('482915');
    await button('พนักงาน').click();
    await button('เลิกใช้').last().click();
    await page.getByRole('dialog').getByRole('button', { name: 'เลิกใช้' }).click();
    await heading('นก').waitFor({ state: 'detached' });

    // ยังเลือกดูประวัติของคนที่เลิกใช้แล้วได้
    await button('ดูประวัติการทำงาน').click();
    await page.getByLabel('คน', { exact: true }).selectOption('นก (เลิกใช้แล้ว)');
    await expect.poll(() => api.auditQuery.staff_id).toBe(api.archivedStaff[0]?.id);
  });

  it('ตั้งเพดานส่วนลด แล้วเครื่องนี้ใช้ค่าใหม่ทันที', async () => {
    await openEnrolled();
    await typePin('482915');
    await button('พนักงาน').click();
    const cap = (name: string) => page.getByRole('button', { name, exact: true });
    await expect.poll(() => cap('10%').getAttribute('aria-pressed')).toBe('true');
    const profile = page.waitForResponse('**/v1/device');
    await cap('5%').click();
    await profile;
    await expect.poll(() => cap('5%').getAttribute('aria-pressed')).toBe('true');
    expect(api.discountCapBp).toBe(500);
    await expect.poll(storedCap).toBe(500);
    await look('discount-cap');
  });

  it('ตั้งพร้อมเพย์: ต้องเห็นชื่อจาก QR ทดสอบและยืนยันด้วย SMS แล้วเลิกใช้ได้', async () => {
    await openEnrolled();
    await typePin('482915');
    await button('พร้อมเพย์').click();
    const idField = field('เบอร์มือถือหรือเลข 13 หลักที่ผูกพร้อมเพย์');
    await idField.fill('081234567');
    await button('แสดง QR ทดสอบ 1 บาท').click();
    await page.getByText('ให้ถูกต้อง').waitFor();
    await look('promptpay-id');
    await idField.fill('0-0000-00000-00-1');
    await button('แสดง QR ทดสอบ 1 บาท').click();
    const qr = page.getByRole('img', { name: 'QR ทดสอบ 1 บาท ของพร้อมเพย์ 0000000000001' });
    expect(await readQr(qr)).toBe(promptpayPayload('0000000000001', 100));
    await button('ชื่อถูกต้อง เริ่มใช้').click();
    await page.getByText('กรุณาใส่ชื่อบัญชี').waitFor();
    await look('promptpay-test');

    // แก้เลขแล้วต้องดู QR ใหม่
    const name = field('ชื่อบัญชีที่ขึ้นในแอปธนาคาร');
    await name.fill('ชื่อของเลขเดิม');
    await button('แก้เลขพร้อมเพย์').click();
    await idField.fill('0812345678');
    await button('แสดง QR ทดสอบ 1 บาท').click();
    expect(await name.inputValue()).toBe('');
    await name.fill('ร้านสมมติ');
    await button('ชื่อถูกต้อง เริ่มใช้').click();
    await heading('ยืนยันว่าเป็นเจ้าของ').waitFor();
    expect(api.promptpay).toBeNull();
    await signIn();
    await button('เลิกใช้').waitFor();
    expect(api.promptpay).toEqual({ id: '0812345678', accountName: 'ร้านสมมติ' });
    await look('promptpay-saved');

    // บันทึกแล้วแต่คำตอบหาย กดไม่เปลี่ยนต้องเห็นเลขที่เซิร์ฟเวอร์ใช้จริง
    await button('เปลี่ยน').click();
    await idField.fill('0000000000001');
    await button('แสดง QR ทดสอบ 1 บาท').click();
    await name.fill('ร้านสมมติ');
    api.loseReplyTo = 'PUT /v1/shop/promptpay';
    await button('ชื่อถูกต้อง เริ่มใช้').click();
    await page.getByRole('alert').waitFor();
    await button('ไม่เปลี่ยน').click();
    await page.getByText('พร้อมเพย์ 0000000000001', { exact: true }).waitFor();

    await button('เลิกใช้').click();
    await page.getByRole('dialog').getByRole('button', { name: 'เลิกใช้' }).click();
    await idField.waitFor();
    expect(api.promptpay).toBeNull();
  });

  it('อีกแท็บเปลี่ยนร้านก่อนเลือกเครื่องหลังสมัคร เบราว์เซอร์นี้ไม่ถูกจับคู่กับร้านนั้น', async () => {
    api.signInAs('otp', false);
    await open();
    await field('ชื่อร้าน').fill('ร้านสมมติ');
    await button('ไปต่อ').click();
    await button('ไปต่อ').click();
    await field('ชื่อที่แสดงบนเครื่องขาย').fill('เจ้าของสมมติ');
    await field('ชื่อ-นามสกุลตามบัตรประชาชน').fill('สมมติ ตัวอย่าง');
    await fillNewPin(6, '482915');
    await button('สร้างร้าน').click();
    await page.getByText('ร้านสมมติ เพิ่มหรือเปลี่ยนเครื่องทีหลังได้').waitFor();

    const { owner } = api.me;
    if (!owner) throw new Error('ต้องเข้าใช้แล้ว');
    const secondShop = { id: '00000000-0000-4000-8000-000000000099', name: 'ร้านที่สอง' };
    api.me.owner = { ...owner, shop: secondShop };
    await button('ขายด้วยเครื่องนี้').click();
    await heading('เบราว์เซอร์นี้เข้าใช้อีกร้านแล้ว').waitFor();
    expect(api.calls).not.toContain('POST /v1/devices/enroll');
  });

  it('อีกแท็บเปลี่ยนไปเข้าอีกร้าน แท็บนี้ไม่บันทึกและพาไปร้านที่เข้าใช้อยู่', async () => {
    api.signInAs('otp');
    await page.goto(web.origin);
    await button('พร้อมเพย์').click();
    await field('เบอร์มือถือหรือเลข 13 หลักที่ผูกพร้อมเพย์').fill('0812345678');
    await button('แสดง QR ทดสอบ 1 บาท').click();
    await field('ชื่อบัญชีที่ขึ้นในแอปธนาคาร').fill('บัญชีของร้านแรก');

    const { owner } = api.me;
    if (!owner) throw new Error('ต้องเข้าใช้แล้ว');
    const secondShop = { id: '00000000-0000-4000-8000-000000000099', name: 'ร้านที่สอง' };
    api.me.owner = { ...owner, shop: secondShop };
    await button('ชื่อถูกต้อง เริ่มใช้').click();
    await heading('เบราว์เซอร์นี้เข้าใช้อีกร้านแล้ว').waitFor();
    await page.getByText('ยังไม่ถูกบันทึก').waitFor();
    expect(api.promptpay).toBeNull();
    await look('shop-changed');

    await button('เปิดร้านที่เข้าใช้อยู่').click();
    await page.getByText('ร้านที่สอง', { exact: true }).waitFor();
    await button('พร้อมเพย์').click();
    await field('เบอร์มือถือหรือเลข 13 หลักที่ผูกพร้อมเพย์').waitFor();
    expect(await heading('เบราว์เซอร์นี้เข้าใช้อีกร้านแล้ว').count()).toBe(0);
  });

  it('ดูประวัติ กรอง และดูต่อ', async () => {
    api.auditLogs = auditLogs();
    await openEnrolled();
    await typePin('482915');
    await button('พนักงาน').click();
    await button('ดูประวัติการทำงาน').click();
    await heading('ประวัติการทำงาน').waitFor();
    const rows = page.locator('tbody tr');
    await expect.poll(() => rows.count()).toBe(50);
    const discount = rows.filter({ hasText: 'ลดราคาบิล R01A-000571' });
    for (const text of ['ฝน', 'ไม่มีผู้อนุมัติ', '24.00', 'ได้รับ']) {
      await discount.getByText(text).waitFor();
    }
    await rows.getByText('เรื่องอื่น (loan.create)').waitFor();
    await look('audit');
    const { from, to } = api.auditQuery;
    expect([from, to]).toEqual([bangkokDay(0), undefined]);

    await button('ดูเพิ่ม').click();
    await expect.poll(() => rows.count()).toBe(55);
    expect(await button('ดูเพิ่ม').count()).toBe(0);

    await page.getByLabel('วันที่').selectOption('เมื่อวาน');
    await page.getByLabel('เรื่อง').selectOption('เงินและส่วนลด');
    await page.getByLabel('คน', { exact: true }).selectOption('ฝน');
    await expect
      .poll(() => api.auditQuery)
      .toEqual({
        from: bangkokDay(1),
        to: bangkokDay(1),
        topic: 'money',
        staff_id: '00000000-0000-4000-8000-000000000012',
      });
    await page.getByLabel('วันที่').selectOption('7 วัน');
    await expect.poll(() => api.auditQuery.from).toBe(bangkokDay(6));
    expect(api.auditQuery.to).toBeUndefined();

    api.online = false;
    await page.getByLabel('วันที่').selectOption('วันนี้');
    await alert().getByText('ดูประวัติได้เมื่อมีเน็ต').waitFor();
    api.online = true;
    await button('ลองใหม่').click();
    await expect.poll(() => rows.count()).toBe(50);

    api.me.owner = null;
    await page.getByLabel('วันที่').selectOption('30 วัน');
    await heading('ใครกำลังขาย').waitFor();
  });

  it('ขออนุมัติ บอกเรื่องและยอดเงิน และใส่ PIN เจ้าของได้', async () => {
    await openApproval();
    await button('ขออนุมัติ').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('ลดทั้งบิล 15%').waitFor();
    await dialog.getByText('24.00 บาท').waitFor();
    await dialog.getByText('PIN 6 หลัก').waitFor();
    await look('approval');
  });

  it('เจ้าของสร้างรหัสให้เครื่องอื่น และเห็นเมื่อเครื่องนั้นจับคู่แล้ว', async () => {
    api.signInAs('otp');
    await open();
    await button('สร้างรหัสจับคู่').click();
    await page.getByText('4729-6135').waitFor();
    await look('pairing-code');
    const { me } = api;
    api.enrollDevice();
    api.me = me;
    await page.getByText('จับคู่กับ Android Chrome แล้ว').waitFor();
    await button('ปิด').click();
    await button('เปลี่ยนเครื่อง').click();
    await page.getByText('เครื่องเดิมขายต่อได้จนกว่าเครื่องใหม่จะใส่รหัส').waitFor();
    await look('replace-device');
  });
});

describe('เข้าใช้ด้วย PIN', () => {
  it('ไม่มีเน็ตก็เข้าได้ทั้งคนขายและเจ้าของ แม้ปิดแล้วเปิดแอปใหม่', async () => {
    await openEnrolled();
    api.online = false;
    await openPage();
    await open();
    await button(/^ฝน/).click();
    await typePin('7316');
    await page.getByText('จุดคิดเงิน 1: ฝน (คนขาย)').waitFor();
    await button('เปลี่ยนคนขาย').click();
    await button(/^เจ้าของสมมติ/).click();
    await typePin('482915');
    await page.getByText('ตอนนี้ไม่มีเน็ต').waitFor();
  });

  it('ผิด 5 ครั้งพัก 1 นาที ปิดแอปแล้วเปิดใหม่ก็ยังพัก และไม่กระทบคนอื่น', async () => {
    await openEnrolled();
    api.online = false;
    await button(/^ฝน/).click();
    for (let i = 0; i < 4; i += 1) {
      await typePin('0000');
      await alert().getByText('PIN ไม่ถูกต้อง').waitFor();
      await page.getByRole('img', { name: 'ใส่แล้ว 0 หลัก' }).waitFor();
    }
    await typePin('0000');
    await alert().getByText('ใส่ PIN ผิดหลายครั้ง').waitFor();

    await openPage();
    await page.clock.install();
    await open();
    await button(/^ฝน/).click();
    await alert().getByText('ใส่ PIN ผิดหลายครั้ง').waitFor();
    await typePin('7316');
    expect(await page.getByRole('img', { name: 'ใส่แล้ว 0 หลัก' }).count()).toBe(1);
    await button(/^เจ้าของสมมติ/).click();
    expect(await alert().count()).toBe(0);

    await button(/^ฝน/).click();
    await page.clock.runFor(61_000);
    await alert().waitFor({ state: 'detached' });
    await typePin('7316');
    await page.getByText('จุดคิดเงิน 1: ฝน (คนขาย)').waitFor();
  });

  it('เปิดสองแท็บก็ไม่ได้ลอง PIN เพิ่ม', async () => {
    await openEnrolled();
    api.online = false;
    const first = page;
    page = await context.newPage();
    await open();
    for (const [tab, times] of [
      [first, 3],
      [page, 2],
    ] as const) {
      await tab.getByRole('button', { name: /^ฝน/ }).click();
      for (let i = 0; i < times; i += 1) {
        await tab.keyboard.type('0000');
        await tab.getByRole('alert').waitFor();
        await tab.getByRole('img', { name: 'ใส่แล้ว 0 หลัก' }).waitFor();
      }
    }
    await alert().getByText('ใส่ PIN ผิดหลายครั้ง').waitFor();
    await first.keyboard.type('7316');
    await first.getByRole('alert').getByText('ใส่ PIN ผิดหลายครั้ง').waitFor();
    await first.close();
  });

  it('พิมพ์จากแป้นพิมพ์ได้ และลบตัวท้ายได้', async () => {
    await openEnrolled();
    await button(/^ฝน/).click();
    await page.keyboard.type('739');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('16');
    await page.getByText('จุดคิดเงิน 1: ฝน (คนขาย)').waitFor();
  });

  it('เซิร์ฟเวอร์ไม่ให้ใช้ PIN แล้วบอกเหตุผล และไม่นับเป็นครั้งที่ผิดในเครื่อง', async () => {
    await openEnrolled();
    api.overrides.set(
      'POST /v1/auth/pin',
      FakeApi.refuse(429, 'pin_limit', 'กรุณายืนยันด้วยรหัสทาง SMS'),
    );
    for (let i = 0; i < 6; i += 1) {
      await typePin('482915');
      await alert().getByText('กรุณายืนยันด้วยรหัสทาง SMS').waitFor();
      await page.getByRole('img', { name: 'ใส่แล้ว 0 หลัก' }).waitFor();
    }
    api.overrides.clear();
    await typePin('482915');
    await heading('เครื่องขาย').waitFor();
  });
});

describe('ให้เจ้าของอนุมัติ', () => {
  const ownerId = '00000000-0000-4000-8000-000000000011';

  it.each([true, false])('อนุมัติในเครื่อง (มีเน็ต: %s) โดยไม่ได้สิทธิ์เจ้าของบนเซิร์ฟเวอร์', async (online) => {
    await openApproval();
    api.online = online;
    api.calls.length = 0;
    await button('ขออนุมัติ').click();
    await typePin('482915');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    const [approval] = await approvals();
    expect(approval?.approvedBy).toBe(ownerId);
    expect(Math.abs(Date.now() - Date.parse(approval?.approvedAt ?? ''))).toBeLessThan(60_000);
    expect(api.calls).toEqual([]);
    expect(api.me.owner).toBeNull();

    // ครั้งต่อไปต้องใส่ใหม่
    await button('ขออนุมัติ').click();
    await page.getByRole('img', { name: 'ใส่แล้ว 0 หลัก' }).waitFor();
    expect(await approvals()).toHaveLength(1);
  });

  it('ปิดหน้า กด Esc หรือใส่ PIN คนขาย ไม่ถือว่าอนุมัติ', async () => {
    await openApproval();
    await button('ขออนุมัติ').click();
    await button('ปิด').click();
    await expect.poll(approvals).toEqual([null]);

    await button('ขออนุมัติ').click();
    await page.keyboard.press('Escape');
    await expect.poll(approvals).toEqual([null, null]);

    await button('ขออนุมัติ').click();
    await typePin('731600');
    await alert().getByText('PIN ไม่ถูกต้อง').waitFor();
    expect(await approvals()).toHaveLength(2);
  });

  it('ปิดหน้าระหว่างตรวจ PIN แล้วผลที่มาทีหลังไม่ถือว่าอนุมัติ', async () => {
    await openApproval();
    await button('ขออนุมัติ').click();
    await page.getByText('PIN 6 หลัก').waitFor();
    await typePin('48291');
    // กดตัวสุดท้ายแล้วปิดทันทีในจังหวะเดียว ก่อนตรวจเสร็จ
    await page.evaluate(async () => {
      const press = (name: string) =>
        [...document.querySelectorAll<HTMLElement>('dialog button')]
          .find((item) => (item.getAttribute('aria-label') ?? item.textContent) === name)
          ?.click();
      press('5');
      await Promise.resolve();
      press('ปิด');
    });
    await expect.poll(approvals).toEqual([null]);
    await page.waitForTimeout(500);
    expect(await approvals()).toEqual([null]);
  });

  it('พิมพ์ PIN จากแป้นพิมพ์แล้วกด Enter ก็ได้รับอนุมัติ', async () => {
    await openApproval();
    await button('ขออนุมัติ').click();
    await page.getByText('PIN 6 หลัก').waitFor();
    await page.keyboard.type('482915');
    await page.keyboard.press('Enter');
    await expect.poll(approvals).toMatchObject([{ approvedBy: ownerId }]);
  });

  it('เครื่องถูกถอดขณะหน้าขออนุมัติเปิดอยู่ PIN ถูกก็ไม่ได้รับอนุมัติ', async () => {
    await openApproval();
    await button('ขออนุมัติ').click();
    await page.getByText('PIN 6 หลัก').waitFor();
    await inDeviceStore('await deviceStore.markRevoked();');
    await typePin('482915');
    await alert().getByText('เครื่องนี้ถูกถอดออกจากร้านแล้ว').waitFor();
    expect(await approvals()).toEqual([]);
  });

  it('ใส่ผิดนับรวมกับหน้าล็อก ครบ 5 ครั้งแล้วพักทั้งสองหน้า', async () => {
    await openEnrolled();
    api.online = false;
    const wrong = async () => {
      await typePin('000000');
      await alert().waitFor();
      await page.getByRole('img', { name: 'ใส่แล้ว 0 หลัก' }).waitFor();
    };
    for (let i = 0; i < 3; i += 1) await wrong();
    await page.addScriptTag({ type: 'module', url: `/@fs${harness}` });
    await button('ขออนุมัติ').click();
    await page.getByText('PIN 6 หลัก').waitFor();
    for (let i = 0; i < 2; i += 1) await wrong();
    await alert().getByText('ใส่ PIN ผิดหลายครั้ง').waitFor();
    await typePin('482915');
    expect(await approvals()).toEqual([]);

    api.online = true;
    await openPage();
    await open();
    await alert().getByText('ใส่ PIN ผิดหลายครั้ง').waitFor();
  });

  it('บันทึกจำนวนครั้งไม่ได้ก็ไม่รับ PIN แม้ถูกต้อง', async () => {
    await openApproval();
    await page.evaluate(() => {
      IDBObjectStore.prototype.put = () => {
        throw new DOMException('เต็ม', 'QuotaExceededError');
      };
    });
    await button('ขออนุมัติ').click();
    await typePin('482915');
    await alert().getByText('พื้นที่ในเครื่องเต็ม').waitFor();
    expect(await approvals()).toEqual([]);
  });

  it('ข้อมูลที่แอปรุ่นก่อนเก็บไว้ไม่มีเพดาน เปิดตอนไม่มีเน็ตได้และใช้ 10%', async () => {
    api.discountCapBp = 500;
    await openEnrolled();
    expect(await storedCap()).toBe(500);
    await inDeviceStore(`
      const database = await deviceStore.database();
      const access = await database.readState('access');
      delete access.profile.shop.discountCapBp;
      await database.writeState('access', access);`);
    api.online = false;
    await openPage();
    await open();
    await button(/^ฝน/).click();
    await typePin('7316');
    await page.getByText('จุดคิดเงิน 1: ฝน (คนขาย)').waitFor();
    expect(await storedCap()).toBe(1000);
  });
});

describe('ขายหลังใส่ PIN', () => {
  /** ใส่สินค้าลงเครื่องแทนการดึงจากเซิร์ฟเวอร์ ซึ่งเป็นงาน A4 */
  const fillShop = async () => {
    await page.addScriptTag({
      type: 'module',
      content: `
        import * as sync from '/src/sync/index.ts';
        import { shopData, skipOpenShift } from '/src/sale-test-data.ts';
        globalThis.sourceModules = { ...sync, shopData, skipOpenShift };`,
    });
    await page.waitForFunction(() => 'sourceModules' in globalThis);
    await page.evaluate(async () => {
      const { openCurrentDevice, applyPull, shopData, skipOpenShift } = globalThis.sourceModules;
      const database = await openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      const { deviceId, shopId } = await database.requireDevice();
      await skipOpenShift(database);
      const rows = shopData('vat', deviceId, 0);
      const shops = rows.shops.map((shop) => ({ ...shop, id: shopId }));
      await applyPull(database, { ...rows, shopId, shops });
      database.close();
    });
  };
  const enter = async (name: RegExp, pin: string) => {
    await button(name).click();
    await typePin(pin);
  };
  const total = (amount: string) => button(new RegExp(`${amount.replace('.', '\\.')}$`));

  it.each([360, 1280])('จอ %i px ขายได้เต็มจอ และบิลอยู่ครบเมื่อเปลี่ยนคนขายหรือเปิดแอปใหม่', async (width) => {
    await page.setViewportSize({ width, height: 800 });
    await openEnrolled();
    await fillShop();
    await enter(/^ฝน/, '7316');
    await button(/^น โซดา|โซดา/)
      .first()
      .click();
    await total('12.00').waitFor();
    const fits = await page.evaluate(() => {
      const { scrollHeight, scrollWidth } = document.documentElement;
      return scrollHeight <= innerHeight && scrollWidth <= innerWidth;
    });
    expect(fits).toBe(true);
    await page.screenshot({ path: `test-results/ui/account-${width}-sale.png` });

    await button('เปลี่ยนคนขาย').click();
    api.online = false;
    await enter(/^เจ้าของสมมติ/, '482915');
    await page.getByText('ตอนนี้ไม่มีเน็ต').waitFor();
    await total('12.00').waitFor();

    await openPage();
    await page.setViewportSize({ width, height: 800 });
    await open();
    await enter(/^ฝน/, '7316');
    await total('12.00').waitFor();
  });

  it('เจ้าของที่มีเน็ตขายได้จากแท็บขาย', async () => {
    await openEnrolled();
    await fillShop();
    await enter(/^เจ้าของสมมติ/, '482915');
    await heading('เครื่องขาย').waitFor();
    await button('ขาย').click();
    await button(/โซดา/).click();
    await total('12.00').waitFor();
    await button('พนักงาน').click();
    await button('ขาย').click();
    await total('12.00').waitFor();
  });

  it.each([360, 1280])('จอ %i px ยังไม่ได้รับข้อมูลร้าน บอกว่ายังไม่พร้อมขาย', async (width) => {
    await page.setViewportSize({ width, height: 800 });
    await openEnrolled();
    await enter(/^ฝน/, '7316');
    await page.getByText('ยังไม่พร้อมขาย').waitFor();
    await expectAccessible(page);
  });
});

describe('เลขผู้เสียภาษีบนใบเสร็จ', () => {
  const pause = () => page.waitForTimeout(550);
  /** ข้อความบนใบเสร็จของบิลใหม่หนึ่งใบ */
  const sellAndRead = async () => {
    await button(/โซดา/).first().click();
    await pause();
    await button(/^รับเงิน/).click();
    await pause();
    await button('พอดี').click();
    await button('ปิดบิล').click();
    await page.getByRole('region', { name: 'ปิดบิลแล้ว' }).waitFor();
    await pause();
    return readReceipt();
  };
  const readReceipt = async () => {
    await button('ดูใบเสร็จ').click();
    const receipt = page.getByRole('dialog', { name: 'ใบเสร็จ' });
    await receipt.locator('canvas').waitFor();
    const lines = await receipt.getByRole('listitem').allInnerTexts();
    await button('ปิด').click();
    await pause();
    return lines;
  };
  const line = 'เลขประจำตัวผู้เสียภาษี 1234567890121';

  it('ใส่เลขแล้วขายตอนไม่มีเน็ต ใบใหม่มีเลข ส่วนใบเดิมไม่เปลี่ยน', async () => {
    await openEnrolled();
    api.shopData = (await inDeviceStore(`
      const { shopData, skipOpenShift } = await import('/src/sale-test-data.ts');
      const { testId } = await import('/src/storage-test-data.ts');
      await skipOpenShift(await deviceStore.database());
      return shopData('no-vat', testId(1, 1), 0);`)) as FakeApi['shopData'];
    await inDeviceStore(`const sync = await import('/src/sync/index.ts'); await sync.syncNow();`);
    await typePin('482915');
    await button('ขาย').click();
    expect((await sellAndRead()).join()).not.toContain('เลขประจำตัวผู้เสียภาษี');

    // เจ้าของใส่เลขจากมือถือ ขณะที่เครื่องขายยังเปิดบิลที่ปิดแล้วค้างไว้
    api.changeTaxId('1234567890121');
    await inDeviceStore(`const sync = await import('/src/sync/index.ts'); await sync.syncNow();`);
    expect((await readReceipt()).join()).not.toContain('เลขประจำตัวผู้เสียภาษี');
    api.online = false;
    await button('ขายบิลต่อไป').click();
    expect(await sellAndRead()).toContain(line);
  });
});

/** แตะซ้ำที่เดิมต้องแค่เปิดหน้าต่าง ส่วนการแตะหลังหยุดแล้วต้องยืนยันได้ */
async function expectRepeatTapOnlyOpens(name: string, dialog: Locator, request: string) {
  await button(name).click();
  const confirm = await dialog.getByRole('button', { name }).boundingBox();
  if (!confirm) throw new Error('ไม่เห็นปุ่มยืนยัน');
  await dialog.getByRole('button', { name: 'ปิด' }).click();
  // เลื่อนจอให้ปุ่มอยู่ตรงที่ปุ่มยืนยันจะขึ้นมา เหมือนคนที่เลื่อนจอมาหยุดตรงนั้นพอดี
  await button(name).evaluate((element, y) => {
    window.scrollBy(0, element.getBoundingClientRect().y - y);
  }, confirm.y);
  const box = await button(name).boundingBox();
  if (!box) throw new Error('ไม่เห็นปุ่ม');
  const top = Math.max(box.y, confirm.y);
  const bottom = Math.min(box.y + box.height, confirm.y + confirm.height);
  expect(bottom, 'ปุ่มต้องทับกัน ไม่งั้นข้อนี้ไม่ได้ทดสอบอะไร').toBeGreaterThan(top);
  await page.waitForTimeout(550);

  // จุดในปุ่มเดิมที่ปุ่มยืนยันขึ้นมาทับ
  const [x, y] = [box.x + box.width / 2, (top + bottom) / 2];
  await page.mouse.click(x, y);
  await dialog.waitFor();
  await page.waitForTimeout(80);
  await page.mouse.click(x, y, { clickCount: 2 });
  await page.waitForTimeout(300);
  expect(api.calls).not.toContain(request);
  await dialog.waitFor();
  await page.waitForTimeout(550);
  await dialog.getByRole('button', { name }).click();
}

it('แตะเลิกใช้พร้อมเพย์ซ้ำเร็ว ๆ แค่เปิดหน้าต่าง ไม่เลิกใช้', async () => {
  // ขนาดจอที่ปุ่มยืนยันขึ้นมาทับปุ่มเดิม
  await page.setViewportSize({ width: 412, height: 915 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  api.promptpay = { id: '0812345678', accountName: 'ร้านสมมติ' };
  api.signInAs('otp');
  await open();
  await button('พร้อมเพย์').click();
  await button('เลิกใช้').waitFor();
  const dialog = page.getByRole('dialog', { name: 'เลิกใช้พร้อมเพย์' });
  await expectRepeatTapOnlyOpens('เลิกใช้', dialog, 'PUT /v1/shop/promptpay');
  await field('เบอร์มือถือหรือเลข 13 หลักที่ผูกพร้อมเพย์').waitFor();
  expect(api.promptpay).toBeNull();
});

describe('เอาเลขผู้เสียภาษีออก', () => {
  const openShopTab = async (method: 'otp' | 'pin') => {
    api.taxProfile = { vatRegistered: false, taxId: '1234567890121' };
    if (method === 'otp') {
      api.signInAs('otp');
      await open();
    } else {
      await openEnrolled();
      await typePin('482915');
    }
    await button('ร้าน').click();
    await button('เอาเลขออก').waitFor();
  };
  const dialog = () => page.getByRole('dialog', { name: 'เอาเลขผู้เสียภาษีออก' });

  it.each([
    [412, 915],
    [600, 800],
  ])('จอ %i×%i แตะซ้ำเร็ว ๆ แค่เปิดหน้าต่าง ไม่เอาเลขออก', async (width, height) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openShopTab('otp');
    await expectRepeatTapOnlyOpens('เอาเลขออก', dialog(), 'PUT /v1/shop/tax-profile');
    await page.getByText('ใบเสร็จยังไม่มีเลขผู้เสียภาษี').waitFor();
  });

  it('ปิดหน้าต่างก่อนเซิร์ฟเวอร์ตอบ การ์ดยังอยู่และเลขไม่เปลี่ยน', async () => {
    await openShopTab('pin');
    let reply = () => {};
    const until = new Promise<void>((resolve) => {
      reply = resolve;
    });
    api.slowReply = { to: 'PUT /v1/shop/tax-profile', until };
    await button('เอาเลขออก').click();
    await page.waitForTimeout(550);
    await dialog().getByRole('button', { name: 'เอาเลขออก' }).click();
    await dialog().getByRole('button', { name: 'ปิด' }).click();
    reply();
    await heading('ยืนยันว่าเป็นเจ้าของ').waitFor();
    await page.getByRole('dialog').getByRole('button', { name: 'ปิด' }).click();
    await page.getByText('1234567890121', { exact: true }).waitFor();
    expect(api.taxProfile.taxId).toBe('1234567890121');
  });

  it('ปิดหน้าต่างแล้วเน็ตหลุด บอกข้อผิดพลาดและโหลดค่าจริงได้', async () => {
    await openShopTab('otp');
    let reply = () => {};
    const until = new Promise<void>((resolve) => {
      reply = resolve;
    });
    api.slowReply = { to: 'PUT /v1/shop/tax-profile', until };
    api.loseReplyTo = 'PUT /v1/shop/tax-profile';
    await button('เอาเลขออก').click();
    await page.waitForTimeout(550);
    await dialog().getByRole('button', { name: 'เอาเลขออก' }).click();
    await dialog().getByRole('button', { name: 'ปิด' }).click();
    reply();
    await alert().waitFor();
    await button('ลองใหม่').click();
    await page.getByText('ใบเสร็จยังไม่มีเลขผู้เสียภาษี').waitFor();
  });
});

it.each(
  [360, 600, 1280].flatMap((width) =>
    (['normal', 'large'] as const).map((size) => ({ width, size })),
  ),
)('หน้าใส่เลขผู้เสียภาษี จอ $width ตัวหนังสือ $size ไม่ล้น', async ({ width, size }) => {
  const check = async () => {
    await page.evaluate((value) => {
      document.documentElement.dataset.textSize = value;
    }, size);
    await expectAccessible(page);
  };
  await page.setViewportSize({ width, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open();
  await signIn();
  await field('ชื่อร้าน').fill('ร้านกาแฟตัวอย่าง');
  await button('ไปต่อ').click();
  await page.getByText('เลขนี้จะพิมพ์บนใบเสร็จทุกใบ').waitFor();
  await check();

  api.signInAs('otp');
  await open();
  await button('ร้าน').click();
  await page.getByText('ใบเสร็จยังไม่มีเลขผู้เสียภาษี').waitFor();
  await check();
  await field('เลขประจำตัวผู้เสียภาษี 13 หลัก').fill('1234567890121');
  await button('บันทึก').click();
  await button('เอาเลขออก').waitFor();
  await check();
});

it.each(
  [360, 600, 1280].flatMap((width) =>
    (['normal', 'large'] as const).map((size) => ({ width, size })),
  ),
)('ชื่อร้านยาวเต็มที่ จอ $width ตัวหนังสือ $size ไม่ล้น', async ({ width, size }) => {
  await page.setViewportSize({ width, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  api.taxProfile = { vatRegistered: true, taxId: '1234567890121' };
  api.shopName = 'ก'.repeat(120);
  api.signInAs('otp');
  await open();
  await button('ร้าน').click();
  await button('เปลี่ยนชื่อ').waitFor();
  await page.evaluate((value) => {
    document.documentElement.dataset.textSize = value;
  }, size);
  await expectAccessible(page);
  await page.screenshot({ path: `test-results/ui/shop-name-${width}-${size}.png`, fullPage: true });
  await button('เปลี่ยนชื่อ').click();
  await field('ชื่อร้าน').waitFor();
  await expectAccessible(page);
  await page.screenshot({
    path: `test-results/ui/shop-name-edit-${width}-${size}.png`,
    fullPage: true,
  });
});

describe('เครื่องกับเซิร์ฟเวอร์รู้ไม่ตรงกัน', () => {
  it.each([
    ['ฐานข้อมูลล่มแต่ API ยังตอบ', 500, 'internal'],
    ['ร้านมีงานค้างเต็มส่วนแบ่ง', 503, 'shop_busy'],
  ])('%s เครื่องยังเปิดแอปและเข้าใช้ได้', async (_name, status, code) => {
    await openEnrolled();
    const down = FakeApi.refuse(status, code, 'ลองใหม่');
    const paths = ['GET /v1/me', 'GET /v1/device', 'POST /v1/auth/pin', 'POST /v1/auth/logout'];
    for (const path of paths) api.overrides.set(path, down);
    await openPage();
    await open();
    await typePin('482915');
    await page.getByText('ตอนนี้ไม่มีเน็ต').waitFor();
  });

  it('เครื่องที่รู้แล้วว่าถูกถอด ตัดเน็ตแล้วก็ใช้ไม่ได้', async () => {
    await openEnrolled();
    if (api.me.device) api.me.device.status = 'revoked';
    await openPage();
    await open();
    await heading('เครื่องนี้ถูกถอดออกจากร้านแล้ว').waitFor();
    api.online = false;
    await openPage();
    await open();
    await heading('เครื่องนี้ถูกถอดออกจากร้านแล้ว').waitFor();
  });

  it('หน้าล็อกที่เปิดค้างไม่รับคนที่ถูกเลิกใช้ และรู้เมื่อเครื่องถูกถอด', async () => {
    await page.clock.install();
    await openEnrolled();
    const cashier = api.staff.pop();
    await button(/^ฝน/).click();
    await typePin('7316');
    await button(/^ฝน/).waitFor({ state: 'detached' });
    await heading('ใครกำลังขาย').waitFor();

    if (cashier) api.staff.push(cashier);
    await page.clock.runFor(61_000);
    await button(/^ฝน/).waitFor();
    if (api.me.device) api.me.device.status = 'revoked';
    await page.clock.runFor(61_000);
    await heading('เครื่องนี้ถูกถอดออกจากร้านแล้ว').waitFor();
  });

  it('จับคู่ใหม่แล้วเน็ตหลุด ไม่แสดงร้านเดิม', async () => {
    await openEnrolled();
    if (api.me.device) api.me.device.status = 'revoked';
    await openPage();
    await open();
    await button('ใส่รหัสจับคู่ใหม่').click();
    api.shopName = 'ร้านใหม่';
    api.overrides.set('GET /v1/me', { status: 502, json: {} });
    await field('รหัสจับคู่ 8 หลัก').fill(pairingCode);
    await button('จับคู่เครื่อง').click();
    await heading('เปิดแอปไม่สำเร็จ').waitFor();
    api.overrides.clear();
    await button('ลองใหม่').click();
    await heading('ร้านใหม่').waitFor();
    // ฐานของเครื่องเดิมยังอยู่ เพราะอาจมีบิลที่ยังไม่ส่ง
    expect((await databases()).filter((name) => name !== 'pos-app')).toHaveLength(2);
  });

  it('ข้อมูลในเครื่องหายแต่เซิร์ฟเวอร์ยังจำเครื่องได้ ต้องจับคู่ใหม่ ไม่เปิดขายด้วยรหัสเครื่องเดิม', async () => {
    await openEnrolled();
    const before = api.me.device?.deviceId;
    await page.goto(`${web.origin}/ui.html`);
    await page.evaluate(async () => {
      for (const { name } of await indexedDB.databases()) {
        await new Promise((resolve, reject) => {
          const request = indexedDB.deleteDatabase(name ?? '');
          request.onsuccess = resolve;
          request.onerror = reject;
        });
      }
    });
    await open();
    await alert().getByText('ข้อมูลร้านในเครื่องนี้หายไป').waitFor();
    await expectAccessible(page);
    expect(await databases()).not.toContain(`pos-${before}`);

    await pair();
    await alert().getByText('เครื่องนี้จับคู่อยู่แล้ว').waitFor();

    // เจ้าของถอดเครื่องจากเครื่องนี้เองก็ได้
    await button('ฉันเป็นเจ้าของ เข้าด้วยเบอร์โทร').click();
    await signIn();
    await button('ถอดเครื่อง').click();
    await page.getByRole('dialog').getByRole('button', { name: 'ถอดเครื่อง' }).click();
    await button('ใส่รหัสจับคู่ใหม่').click();
    await pair();
    await heading('ใครกำลังขาย').waitFor();
    expect(api.me.device?.deviceId).not.toBe(before);
  });

  it('ข้อมูลในเครื่องหายขณะสิทธิ์เจ้าของค้างอยู่ ไม่เข้าหน้าเจ้าของเอง', async () => {
    api.enrollDevice();
    api.signInAs('otp');
    await open();
    await alert().getByText('ข้อมูลร้านในเครื่องนี้หายไป').waitFor();
    expect(api.me.owner).toBeNull();
  });

  it('แท็บที่เปิดก่อนจับคู่ใช้เครื่องที่อีกแท็บจับคู่ได้', async () => {
    api.online = false;
    await open();
    await button('ลองใหม่').waitFor();
    const first = page;
    api.online = true;
    page = await context.newPage();
    await openEnrolled();
    await first.getByRole('button', { name: 'ลองใหม่' }).click();
    await first.getByRole('heading', { name: 'ใครกำลังขาย' }).waitFor();
    await first.close();
  });

  it('พื้นที่ในเครื่องไม่พอ บอกก่อนใช้รหัสจับคู่', async () => {
    await page.addInitScript(() => {
      navigator.storage.estimate = async () => ({ usage: 99_000_000, quota: 100_000_000 });
    });
    await open();
    await button('จับคู่เครื่องนี้กับร้าน').click();
    await pair();
    await alert().getByText('พื้นที่ในเครื่องเต็ม').waitFor();
    expect(api.calls).not.toContain('POST /v1/devices/enroll');
  });

  describe('เบราว์เซอร์รุ่นที่ทำบิลหายได้', () => {
    const useChrome = (version: number) =>
      page.addInitScript((major) => {
        const userAgent = navigator.userAgent.replace(/Chrome\/\d+/, `Chrome/${major}`);
        Object.defineProperty(navigator, 'userAgent', { get: () => userAgent });
      }, version);

    it('Chrome 158 จับคู่ไม่ได้ บอกให้อัปเดต และยังเข้าเป็นเจ้าของได้', async () => {
      await useChrome(158);
      await open();
      await button('จับคู่เครื่องนี้กับร้าน').click();
      await heading('อัปเดต Chrome ก่อนจับคู่เครื่องนี้').waitFor();
      await page.getByText('กรุณาอัปเดต Chrome เป็นรุ่นล่าสุด').waitFor();
      expect(await field('รหัสจับคู่ 8 หลัก').count()).toBe(0);
      await expectAccessible(page);
      await button('ฉันเป็นเจ้าของ เข้าด้วยเบอร์โทร').click();
      await field('เบอร์โทร').waitFor();
      expect(api.calls).not.toContain('POST /v1/devices/enroll');
    });

    it('สร้างร้านด้วย Chrome 158 แล้วเลือกขายด้วยเครื่องนี้ไม่ได้ แต่ไปหน้าเครื่องขายได้', async () => {
      await useChrome(158);
      api.signInAs('otp', false);
      await open();
      await field('ชื่อร้าน').fill('ร้านสมมติ');
      await button('ไปต่อ').click();
      await button('ไปต่อ').click();
      await field('ชื่อที่แสดงบนเครื่องขาย').fill('เจ้าของสมมติ');
      await field('ชื่อ-นามสกุลตามบัตรประชาชน').fill('สมมติ ตัวอย่าง');
      await fillNewPin(6, '482915');
      await button('สร้างร้าน').click();
      await heading('ร้านพร้อมแล้ว จะขายด้วยเครื่องไหน').waitFor();
      await page.getByText('กรุณาอัปเดต Chrome เป็นรุ่นล่าสุด').waitFor();
      expect(await button('ขายด้วยเครื่องนี้').count()).toBe(0);
      await button('ขายด้วยเครื่องอื่น').click();
      await heading('เครื่องขาย').waitFor();
      await button('ขายด้วยเครื่องนี้').click();
      await alert().getByText('กรุณาอัปเดต Chrome เป็นรุ่นล่าสุด').waitFor();
      expect(api.calls).not.toContain('POST /v1/devices/enroll');
    });

    it('ข้อมูลในเครื่องหายใน Chrome 158 บอกทั้งให้อัปเดตและให้ถอดเครื่อง', async () => {
      await useChrome(158);
      api.enrollDevice();
      await open();
      await heading('อัปเดต Chrome ก่อนจับคู่เครื่องนี้').waitFor();
      await alert().getByText('กรุณาอัปเดต Chrome เป็นรุ่นล่าสุด').waitFor();
      await alert().getByText('ข้อมูลร้านในเครื่องนี้หายไป').waitFor();
    });

    it('Chrome 159 จับคู่ได้', async () => {
      await useChrome(159);
      await openEnrolled();
    });
  });

  it('อีกแท็บจับคู่ใหม่แล้ว แท็บเดิมเปลี่ยนไปใช้ร้านใหม่เอง', async () => {
    await openEnrolled();
    const other = await context.newPage();
    api.me.device = null;
    await other.goto(web.origin);
    await other.getByRole('button', { name: 'จับคู่เครื่องนี้กับร้าน' }).click();
    await other.getByLabel('รหัสจับคู่ 8 หลัก').fill(pairingCode);
    api.shopName = 'ร้านใหม่';
    await other.getByRole('button', { name: 'จับคู่เครื่อง', exact: true }).click();
    await other.getByRole('heading', { name: 'ร้านใหม่' }).waitFor();

    await heading('ร้านสมมติ').waitFor();
    await button(/^ฝน/).click();
    await typePin('7316');
    await heading('ร้านใหม่').waitFor();
  });

  it('เซิร์ฟเวอร์ไม่ตอบ หน้าล็อกยังขึ้นทันทีและคนขายเข้าได้', async () => {
    await openEnrolled();
    await context.unroute('**/v1/**');
    await context.route('**/v1/**', () => {});
    await openPage();
    await open();
    await heading('ใครกำลังขาย').waitFor({ timeout: 3000 });
    await button(/^ฝน/).click();
    await typePin('7316');
    await page.getByText('จุดคิดเงิน 1: ฝน (คนขาย)').waitFor();
  });
});

describe('สิทธิ์เจ้าของบนเครื่องขาย', () => {
  it('ล็อกตอนไม่มีเน็ตแล้วสิทธิ์เจ้าของจบก่อนคำขอถัดไป', async () => {
    await openEnrolled();
    await typePin('482915');
    await heading('เครื่องขาย').waitFor();
    api.online = false;
    await button('เปลี่ยนคนขาย').click();
    await heading('ใครกำลังขาย').waitFor();
    expect(api.me.owner, 'เซิร์ฟเวอร์ยังไม่รู้').not.toBeNull();

    await openPage();
    api.calls.length = 0;
    api.online = true;
    await open();
    await heading('ใครกำลังขาย').waitFor();
    expect(api.calls[0]).toBe('POST /v1/auth/logout');
    expect(api.me.owner).toBeNull();
  });

  it('งานที่ต้องใช้ SMS ขอยืนยันแล้วทำต่อให้ และถอดเครื่องนี้แล้วออกทันที', async () => {
    await openEnrolled();
    await typePin('482915');
    await button('ถอดเครื่อง').click();
    await page.getByRole('dialog').getByRole('button', { name: 'ถอดเครื่อง' }).click();
    await heading('ยืนยันว่าเป็นเจ้าของ').waitFor();
    expect(api.me.device?.status).toBe('active');
    await signIn();
    await heading('เครื่องนี้ถูกถอดออกจากร้านแล้ว').waitFor();
  });

  it('ตั้งจุดเป็นรับออเดอร์อย่างเดียวได้เมื่อร้านใช้โต๊ะ และต้องเหลือจุดรับเงิน', async () => {
    await openEnrolled();
    const [first] = api.registers;
    if (!first) throw new Error('ไม่มีจุดคิดเงิน');
    const second = { ...first, id: '00000000-0000-4000-8000-000000000704', name: 'จุดคิดเงิน 2' };
    api.registers.push({ ...second, code: '02', device: null });
    await typePin('482915');
    await heading('จุดคิดเงิน 2').waitFor();
    const switches = page.getByRole('switch', { name: 'รับออเดอร์อย่างเดียว' });
    expect(await switches.count()).toBe(0);
    api.usesTables = true;
    await button('พนักงาน').click();
    await heading('พนักงาน').waitFor();
    await button('เครื่องขาย').click();
    await switches.nth(1).click();
    await page.getByText('ไม่มีลิ้นชัก ไม่ต้องเปิดกะ').waitFor();
    expect(api.registers.map(({ takesPayment }) => takesPayment)).toEqual([true, false]);
    expect(await switches.nth(0).isDisabled()).toBe(true);
    for (const width of [360, 600, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await expectAccessible(page);
      await page.screenshot({ path: `test-results/ui/order-only-switch-${width}.png` });
    }
    // เจ้าของอีกคนเปลี่ยนไปก่อน เซิร์ฟเวอร์ปฏิเสธแล้วบอกเหตุผล
    await switches.nth(1).click();
    await page.getByText('ไม่มีลิ้นชัก ไม่ต้องเปิดกะ').waitFor({ state: 'detached' });
    api.registers = api.registers.map((row, index) => ({ ...row, takesPayment: index === 1 }));
    await switches.nth(1).click();
    await alert().getByText('ร้านต้องมีจุดที่รับเงินได้อย่างน้อยหนึ่งจุด').waitFor();

    // เหลือจุดรับเงินที่ยังไม่มีเครื่อง
    await button('พนักงาน').click();
    await heading('พนักงาน').waitFor();
    await button('เครื่องขาย').click();
    await alert().getByText('จุดที่รับเงินได้ยังไม่มีเครื่อง').waitFor();
    await switches.nth(0).click();
    await alert().waitFor({ state: 'detached' });
  });

  it('สิทธิ์หมดอายุแล้วกลับไปหน้าใส่ PIN', async () => {
    await openEnrolled();
    await typePin('482915');
    // รอให้โหลดเสร็จ ไม่งั้นการโหลดที่ค้างอยู่เจอสิทธิ์หมดอายุก่อนกดเมนู
    await button('ถอดเครื่อง').waitFor();
    api.me.owner = null;
    await button('พนักงาน').click();
    await heading('ใครกำลังขาย').waitFor();
  });
});

describe('เปิดแอปและสมัครเมื่อมีปัญหา', () => {
  it('ไม่มีเน็ตและยังไม่เคยจับคู่ บอกให้ลองใหม่ และไปต่อได้', async () => {
    api.online = false;
    await open();
    await page.getByText('ต่อเซิร์ฟเวอร์ไม่ได้').waitFor();
    api.online = true;
    await button('ลองใหม่').click();
    await heading('ใส่เบอร์โทรของเจ้าของร้าน').waitFor();
  });

  it('สร้างร้านแล้วเน็ตหลุดก่อนได้คำตอบ กดซ้ำแล้วไปต่อได้', async () => {
    api.signInAs('otp', false);
    await open();
    await field('ชื่อร้าน').fill('ร้านสมมติ');
    await button('ไปต่อ').click();
    await button('ไปต่อ').click();
    await field('ชื่อที่แสดงบนเครื่องขาย').fill('เจ้าของสมมติ');
    await field('ชื่อ-นามสกุลตามบัตรประชาชน').fill('สมมติ ตัวอย่าง');
    await fillNewPin(6, '482915');
    api.online = false;
    await button('สร้างร้าน').click();
    await alert().getByText('ต่อเซิร์ฟเวอร์ไม่ได้').waitFor();
    api.online = true;
    api.signInAs('otp');
    await fillNewPin(6, '937104');
    api.overrides.set('POST /v1/shops', FakeApi.refuse(409, 'shop_exists', 'เบอร์นี้มีร้านอยู่แล้ว'));
    await button('สร้างร้าน').click();
    await heading('ร้านพร้อมแล้ว จะขายด้วยเครื่องไหน').waitFor();
    await page.getByText('PIN ที่ใช้ได้อาจเป็นค่าที่กรอกครั้งก่อน').waitFor();
    await button('ขายด้วยเครื่องอื่น').click();
    await heading('เครื่องขาย').waitFor();
  });
});

describe('แอปที่ build แล้ว', () => {
  let outDir: string;
  let built: Awaited<ReturnType<typeof startBuiltWeb>>;
  beforeAll(async () => {
    outDir = await mkdtemp(join(tmpdir(), 'pos-account-'));
    built = await startBuiltWeb(outDir);
  });
  afterAll(async () => {
    await built?.close();
    await rm(outDir, { recursive: true, force: true });
  });

  it('ปิดเซิร์ฟเวอร์แล้วเปิดแอปใหม่ คนขายและเจ้าของยังเข้าใช้ได้', async () => {
    await openEnrolled(built.origin);
    await page.evaluate(async () => void (await navigator.serviceWorker.ready));
    await built.close();
    api.online = false;
    await context.setOffline(true);

    await openPage();
    await page.goto(built.origin);
    await button(/^ฝน/).click();
    await typePin('7316');
    await page.getByText('จุดคิดเงิน 1: ฝน (คนขาย)').waitFor();
    await button('เปลี่ยนคนขาย').click();
    await button(/^เจ้าของสมมติ/).click();
    await typePin('482915');
    await page.getByText('ตอนนี้ไม่มีเน็ต').waitFor();
  });
});
