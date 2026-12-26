import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeApi, smsCode } from './fake-api.ts';
import { cardName, requestCode } from './fake-recovery.ts';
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
  context = await web.browser.newContext({
    viewport: { width: 412, height: 915 },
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
const field = (label: string) => page.getByLabel(label, { exact: true });
const text = (value: string | RegExp) => page.getByText(value).first();
const heading = (name: string | RegExp) => page.getByRole('heading', { name });
const dialog = () => page.getByRole('dialog');
const newPhone = '0898765432';

const open = () => page.goto(web.origin);
async function openEnrolled() {
  await open();
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await field('รหัสจับคู่ 8 หลัก').fill('47296135');
  await button('จับคู่เครื่อง').click();
  await heading('ใครกำลังขาย').waitFor();
}
async function openFromLock() {
  await button('ลืม PIN').click();
  await button('เบอร์เจ้าของใช้ไม่ได้แล้ว').click();
  await field('เบอร์ใหม่ของเจ้าของ').waitFor();
}
async function sendRequest() {
  await field('เบอร์ใหม่ของเจ้าของ').fill(newPhone);
  await button('ส่งรหัสไปเบอร์ใหม่').click();
  await field('รหัสจาก SMS ที่เบอร์ใหม่').fill(smsCode);
  await button('ส่งคำขอ').click();
}
async function signInWithNewPhone(label: string) {
  await field(label).fill(newPhone);
  await button('ส่งรหัสทาง SMS').click();
  await field('รหัสจาก SMS').fill(smsCode);
  await button('ไปต่อ').click();
}
async function fillNewPin() {
  await field('PIN ใหม่ 6 หลัก').fill('937104');
  await field('ใส่ PIN ใหม่อีกครั้ง').fill('937104');
}
/** ปุ่มเปิดหน้ากันแตะซ้ำที่เดิม ชุดทดสอบแตะเร็วกว่าคนจึงใช้แป้นพิมพ์ */
const openWithKeyboard = (name: RegExp) => button(name).press('Enter');
async function openOperator() {
  api.membership.isOperator = true;
  api.signInAs('otp', false);
  await open();
  await openWithKeyboard(/^คำขอกู้ร้าน/);
}
async function fillCheck(name = cardName) {
  await field('เลขคำขอที่ผู้ขออ่านให้ฟัง').fill(requestCode);
  await fillSeen(name);
}
async function fillSeen(name: string) {
  await page.getByRole('checkbox', { name: /^หันหน้าซ้ายขวา/ }).check();
  await page.getByRole('checkbox', { name: /^หน้าตรงกับบัตร/ }).check();
  await field('ชื่อ-นามสกุลบนบัตร').fill(name);
}
async function fillApproval() {
  await button('ส่งรหัสอนุมัติไปเบอร์ของฉัน').click();
  await field('รหัสอนุมัติจาก SMS').fill(smsCode);
}

describe('ผู้ขอ', () => {
  it('เปิดคำขอจากหน้าลืม PIN เห็นเลขคำขอ กลับไปขายได้ และยกเลิกได้', async () => {
    await openEnrolled();
    await openFromLock();
    await text('ขอจากค่ายมือถือก่อน').waitFor();
    await field('เบอร์ใหม่ของเจ้าของ').fill('02123');
    await button('ส่งรหัสไปเบอร์ใหม่').click();
    await text('ใส่เบอร์มือถือ 10 หลัก').waitFor();
    await sendRequest();
    await heading('รอทีมงานโทรหา').waitFor();
    await text('4821 7730').waitFor();
    await text('ขายได้ตามปกติ').waitFor();
    await button('กลับไปหน้าใส่ PIN').click();
    await heading('ใครกำลังขาย').waitFor();
    await button('ดูคำขอกู้ร้านของเครื่องนี้').click();
    await button('ยกเลิกคำขอ').click();
    await field('เบอร์ใหม่ของเจ้าของ').waitFor();
  });

  it('เครื่องนี้ขอเกินกำหนดแล้ว บอกทางที่ยังขอได้', async () => {
    await openEnrolled();
    await openFromLock();
    api.overrides.set(
      'POST /v1/recoveries',
      FakeApi.refuse(429, 'recovery_limit', 'ร้านนี้ขอครบจำนวนแล้ว'),
    );
    await sendRequest();
    await text('ร้านนี้ขอครบจำนวนแล้ว').waitFor();
    await text('ยังขอได้จากมือถือที่ใส่ซิมใหม่').waitFor();
  });

  it('เครื่องที่ถูกถอดเปิดคำขอได้', async () => {
    await openEnrolled();
    if (api.me.device) api.me.device.status = 'revoked';
    await open();
    await button('เบอร์เจ้าของใช้ไม่ได้แล้ว').click();
    await sendRequest();
    await text('4821 7730').waitFor();
    await text('อย่าล้างข้อมูลเบราว์เซอร์').waitFor();
    expect(await text('ขายได้ตามปกติ').count()).toBe(0);
  });

  it('เครื่องหายด้วย เข้าใช้ด้วยเบอร์ใหม่แล้วขอได้ และเข้าใหม่เห็นสถานะ', async () => {
    await open();
    await button('เบอร์เจ้าของใช้ไม่ได้แล้ว').click();
    await signInWithNewPhone('เบอร์ใหม่ของเจ้าของ');
    await text('ยังมีเครื่องขายของร้านอยู่ไหม').waitFor();
    await button('เครื่องหายด้วย ขอร้านคืน').click();
    await heading('รอทีมงานโทรหา').waitFor();
    await open();
    await heading('รอทีมงานโทรหา').waitFor();
    expect(await heading('ร้านของคุณ').count()).toBe(0);
  });

  it('เบอร์ที่คำขอไม่ผ่าน สมัครร้านใหม่ได้', async () => {
    api.recovery.request({ status: 'rejected', code: null });
    api.signInAs('otp', false);
    await open();
    await button('สมัครร้านใหม่ด้วยเบอร์นี้').click();
    await field('ชื่อร้าน').waitFor();
  });

  it('ทีมงานไม่อนุมัติ เปิดคำขอใหม่ได้', async () => {
    api.recovery.request({ status: 'rejected' });
    await openEnrolled();
    await openFromLock().catch(() => {});
    await heading('ทีมงานไม่อนุมัติคำขอนี้').waitFor();
    await button('เปิดคำขอใหม่').click();
    await sendRequest();
    await heading('รอทีมงานโทรหา').waitFor();
  });
});

describe('รับร้านคืน', () => {
  it('จากเครื่องขาย ใส่รหัสของเบอร์ใหม่ ตั้ง PIN แล้วไปตรวจเครื่องทันที', async () => {
    await openEnrolled();
    const [register] = api.registers;
    if (!register?.device) throw new Error('ไม่มีเครื่อง');
    register.device.enrolledAt = api.recovery.at(-200);
    const suspect = { ...register.device, id: '00000000-0000-4000-8000-000000000702' };
    api.registers.push({
      id: '00000000-0000-4000-8000-000000000703',
      code: '02',
      name: 'จุดคิดเงิน 2',
      takesPayment: true,
      device: { ...suspect, enrolledAt: api.recovery.at(-10) },
      previousDevices: [],
    });
    api.recovery.request({
      status: 'ready',
      effectiveAt: api.recovery.at(0),
      openedAt: api.recovery.at(-8),
    });
    await open();
    await button('ดูคำขอกู้ร้านของเครื่องนี้').click();
    await text('เบอร์เดิมจะเข้าร้านนี้ไม่ได้อีก').waitFor();
    await button('รับร้านคืน').click();
    await field('เบอร์ใหม่ของเจ้าของ').fill(newPhone);
    await button('ส่งรหัสไปเบอร์ใหม่').click();
    await field('รหัสจาก SMS ที่เบอร์ใหม่').fill(smsCode);
    await fillNewPin();
    await button('ตั้ง PIN และรับร้านคืน').click();
    await text('ได้ร้านคืนแล้ว').waitFor();
    expect(api.recovery.completed).toEqual({ pin: '937104', hasProof: true });
    expect(await page.getByRole('heading', { level: 2 }).allInnerTexts()).toEqual([
      'จุดคิดเงิน 2',
      'จุดคิดเงิน 1',
    ]);
    expect(await text(/^ตรวจเครื่องนี้ จับคู่เมื่อ/).count()).toBe(1);
    await expectAccessible(page);

    // PIN ใหม่ใช้บนเครื่องนี้ได้
    await button('เปลี่ยนคนขาย').click();
    for (const digit of '937104') await button(digit).click();
    await heading('เครื่องขาย').waitFor();
    expect(await text('ได้ร้านคืนแล้ว').count()).toBe(0);
  });

  it('จากมือถือที่เข้าใช้ด้วยเบอร์ใหม่ ไม่ต้องใส่รหัสซ้ำ', async () => {
    api.recovery.request({
      status: 'ready',
      effectiveAt: api.recovery.at(0),
      canComplete: true,
      code: null,
    });
    api.signInAs('otp', false);
    await open();
    await button('รับร้านคืน').click();
    await fillNewPin();
    await button('ตั้ง PIN และรับร้านคืน').click();
    await text('ได้ร้านคืนแล้ว').waitFor();
    expect(api.recovery.completed).toEqual({ pin: '937104', hasProof: false });
  });

  it('มีเหตุให้ทีมงานต้องตรวจเพิ่ม บอกแล้วกลับไปดูสถานะได้', async () => {
    api.recovery.request({
      status: 'ready',
      effectiveAt: api.recovery.at(0),
      canComplete: true,
      code: null,
    });
    api.signInAs('otp', false);
    await open();
    await button('รับร้านคืน').click();
    await fillNewPin();
    api.overrides.set(
      'POST /v1/recoveries/complete',
      FakeApi.refuse(409, 'recovery_contested', 'รอทีมงานตรวจ'),
    );
    await button('ตั้ง PIN และรับร้านคืน').click();
    await page.getByRole('alert').getByText('รอทีมงานตรวจ').waitFor();
    await button('ย้อนกลับ').click();
    await button('รับร้านคืน').waitFor();
  });

  it('คำตอบหายหลังรับร้านแล้ว กดซ้ำไม่พาไปเปิดคำขอใหม่', async () => {
    await openEnrolled();
    api.recovery.request({ status: 'ready', effectiveAt: api.recovery.at(0) });
    await open();
    await button('ดูคำขอกู้ร้านของเครื่องนี้').click();
    await button('รับร้านคืน').click();
    await field('เบอร์ใหม่ของเจ้าของ').fill(newPhone);
    await button('ส่งรหัสไปเบอร์ใหม่').click();
    await field('รหัสจาก SMS ที่เบอร์ใหม่').fill(smsCode);
    await fillNewPin();
    api.loseReplyTo = 'POST /v1/recoveries/complete';
    await button('ตั้ง PIN และรับร้านคืน').click();
    await page.getByRole('alert').getByText('ต่อเซิร์ฟเวอร์ไม่ได้').waitFor();
    await button('ตั้ง PIN และรับร้านคืน').click();
    await heading('คำขอนี้จบแล้ว').waitFor();
    await button('กลับไปหน้าใส่ PIN').click();
    await heading('ใครกำลังขาย').waitFor();
  });
});

describe('แถบแจ้งและการคัดค้าน', () => {
  it('หน้าล็อก คัดค้านได้หลังยืนยันเบอร์ และสิทธิ์ไม่ค้างหลังปิด', async () => {
    api.recovery.notify();
    await openEnrolled();
    await text('มีคนขอย้ายร้านไปเบอร์ลงท้าย 0000').waitFor();
    await text(/มีผลได้ตั้งแต่/).waitFor();
    await button('ฉันไม่ได้ขอ').click();
    await dialog().getByRole('button', { name: 'ฉันยังเป็นเจ้าของ' }).click();
    await signInWithNewPhone('เบอร์โทร');
    await heading('คัดค้านแล้ว').waitFor();
    await button('เข้าใจแล้ว').click();
    await text('ร้านไม่ย้ายจนกว่าทีมงานตัดสิน').waitFor();
    expect(await button('ฉันไม่ได้ขอ').count()).toBe(0);
    expect(api.me.owner).toBeNull();
  });

  it('คำขอจบระหว่างเปิดหน้าต่าง หน้าล็อกกลับมารับ PIN และสิทธิ์ไม่ค้าง', async () => {
    api.recovery.notify();
    await openEnrolled();
    await button('ฉันไม่ได้ขอ').click();
    await dialog().getByRole('button', { name: 'ฉันยังเป็นเจ้าของ' }).click();
    api.overrides.set(
      `POST /v1/recoveries/${api.recovery.id}/object`,
      FakeApi.refuse(409, 'recovery_closed', 'คำขอนี้จบแล้ว'),
    );
    await signInWithNewPhone('เบอร์โทร');
    await text('คำขอนี้จบแล้ว').waitFor();
    expect(api.me.owner).not.toBeNull();
    api.recovery.notices = [];
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await dialog().waitFor({ state: 'detached' });
    await expect.poll(() => api.me.owner).toBeNull();
    await page.keyboard.type('482915');
    await heading('เครื่องขาย').waitFor();
  });

  it.each(['คัดค้าน', 'ลืม PIN'])('ปิดหน้าต่าง%sระหว่างรอผลตรวจรหัส สิทธิ์ไม่ค้าง', async (name) => {
    api.recovery.notify();
    await openEnrolled();
    if (name === 'คัดค้าน') {
      await button('ฉันไม่ได้ขอ').click();
      await dialog().getByRole('button', { name: 'ฉันยังเป็นเจ้าของ' }).click();
    } else await button('ลืม PIN').click();
    const slow = Promise.withResolvers<void>();
    const before = Promise.withResolvers<void>();
    await page.route('**/v1/auth/otp/verify', async (route) => {
      before.resolve();
      await slow.promise;
      await route.fallback();
    });
    await signInWithNewPhone('เบอร์โทร');
    await before.promise;
    const logouts = () => api.calls.filter((call) => call === 'POST /v1/auth/logout').length;
    await page.keyboard.press('Escape');
    await dialog().waitFor({ state: 'detached' });
    const ended = logouts();
    slow.resolve();
    await expect.poll(logouts).toBeGreaterThan(ended);
    await expect.poll(() => api.me.owner).toBeNull();
    // กดคัดค้านก่อนยืนยันเบอร์หนึ่งครั้ง และไม่ส่งอีกหลังปิด
    const objections = api.calls.filter((call) => call.endsWith('/object'));
    expect(objections).toHaveLength(name === 'คัดค้าน' ? 1 : 0);
  });

  it('หน้าเจ้าของที่เข้าใช้ด้วย SMS คัดค้านได้เลย', async () => {
    api.recovery.notify();
    api.signInAs('otp');
    await open();
    await button('ฉันไม่ได้ขอ').click();
    await dialog().getByRole('button', { name: 'ฉันยังเป็นเจ้าของ' }).click();
    await heading('คัดค้านแล้ว').waitFor();
    expect(api.me.owner).not.toBeNull();
  });
});

describe('ทีมงาน', () => {
  it('ตรวจทีละข้อ ชื่อไม่ตรงไปต่อไม่ได้ แล้วอนุมัติด้วย SMS', async () => {
    api.recovery.submit();
    await openOperator();
    await openWithKeyboard(/^ร้านสมมติ/);
    await text('0898765432').waitFor();
    await button('ตรวจชื่อ').click();
    await text('ต้องขอให้ทำท่าตามขั้นตอนก่อน').waitFor();
    expect(api.recovery.detail?.attemptsLeft).toBe(5);
    await fillCheck('คนอื่น สมมติ');
    await button('ตรวจชื่อ').click();
    await page.getByRole('alert').getByText('ไม่ตรงกับชื่อที่ร้านบันทึกไว้').waitFor();
    await text('ลองได้อีก 4 ครั้ง').waitFor();
    expect(await button('อนุมัติ').count()).toBe(0);
    await field('ชื่อ-นามสกุลบนบัตร').fill(cardName);
    await button('ตรวจชื่อ').click();
    await heading('อนุมัติคำขอ').waitFor();
    expect(await button('อนุมัติ').isDisabled()).toBe(true);
    await fillApproval();
    await button('อนุมัติ').click();
    await text('อนุมัติแล้ว รอครบกำหนด').waitFor();
    expect(await field('เลขคำขอที่ผู้ขออ่านให้ฟัง').count()).toBe(0);
  });

  it('เครื่องหายด้วย เลือกร้านพร้อมเหตุผลและหลักฐานสองอย่างก่อนตรวจ', async () => {
    api.recovery.submit({ shop: null, hasDevice: false, device: null });
    await openOperator();
    await openWithKeyboard(/^0898765432/);
    await field('ค้นชื่อร้าน').fill('สมมติ');
    await button('ค้นหาร้าน').click();
    await button('ร้านสมมติ').click();
    await field('ทำไมจึงเชื่อว่าเป็นร้านนี้').fill('บอกชื่อร้านและจำนวนเครื่องตรง');
    await field('หลักฐานเสริมที่ 1').fill('จำยอดขายวันล่าสุดได้');
    await button('ผูกคำขอกับร้านนี้').click();
    await text('กรุณาใส่เหตุผล').waitFor();
    await field('หลักฐานเสริมที่ 2').fill('จำชื่อพนักงานได้ครบ');
    await button('ผูกคำขอกับร้านนี้').click();
    await heading('ตรวจผู้ขอ').waitFor();
    await text('จำชื่อพนักงานได้ครบ').waitFor();
    expect(await button('อนุมัติ').count()).toBe(0);
  });

  it('ปฏิเสธต้องมีเหตุผล แล้วคำขอหายจากรายการ', async () => {
    api.recovery.submit();
    await openOperator();
    await openWithKeyboard(/^ร้านสมมติ/);
    await button('ปฏิเสธคำขอ').click();
    const submit = dialog().getByRole('button', { name: 'ปฏิเสธคำขอ' });
    await submit.click();
    await text('กรุณาใส่เหตุผล').waitFor();
    await field('เหตุผล').fill('ภาพไม่ชัด');
    await submit.click();
    await text('ไม่มีคำขอที่ค้างอยู่').waitFor();
  });

  const objected = {
    status: 'objected',
    currentPhone: '+66812345678',
    isChecked: true,
  } as const;

  it('ผู้คัดค้านผ่านการตรวจ คำขอจบ', async () => {
    api.recovery.submit({ ...objected, absentFrom: api.recovery.at(2) });
    await openOperator();
    await openWithKeyboard(/^ร้านสมมติ/);
    await text('0812345678').waitFor();
    await fillSeen(cardName);
    await fillApproval();
    await button('ตัดสิน').click();
    await text('ผู้คัดค้านเป็นเจ้าของ ปิดคำขอแล้ว').waitFor();
  });

  it('ผู้คัดค้านไม่มาตรวจ ตัดสินได้เมื่อครบเวลาเท่านั้น', async () => {
    const detail = api.recovery.submit({ ...objected, absentFrom: api.recovery.at(2) });
    await openOperator();
    await openWithKeyboard(/^ร้านสมมติ/);
    await button('ไม่มาตรวจ').click();
    await fillApproval();
    await text('เลือกข้อนี้ได้ตั้งแต่').waitFor();
    expect(await button('ตัดสิน').isDisabled()).toBe(true);

    detail.absentFrom = api.recovery.at(-1);
    await button('ย้อนกลับ').click();
    await openWithKeyboard(/^ร้านสมมติ/);
    await button('ไม่มาตรวจ').click();
    await field('เหตุผล').fill('โทรสามครั้งไม่รับ');
    await fillApproval();
    await button('ตัดสิน').click();
    await heading('อนุมัติคำขอ').waitFor();
  });

  it('คำตอบของการตัดสินหาย เห็นผลล่าสุดทันที', async () => {
    api.recovery.submit({ ...objected, absentFrom: api.recovery.at(-1) });
    await openOperator();
    await openWithKeyboard(/^ร้านสมมติ/);
    await button('ไม่มาตรวจ').click();
    await field('เหตุผล').fill('โทรสามครั้งไม่รับ');
    await fillApproval();
    api.loseReplyTo = `POST /v1/operator/recoveries/${api.recovery.id}/settle`;
    await button('ตัดสิน').click();
    await heading('อนุมัติคำขอ').waitFor();
  });

  it.each(['ตัดสิน', 'ปฏิเสธคำขอ'])('คำตอบของการ%sหายหลังคำขอจบ กลับไปที่รายการ', async (name) => {
    api.recovery.submit({ ...objected, absentFrom: api.recovery.at(2) });
    await openOperator();
    await openWithKeyboard(/^ร้านสมมติ/);
    await text('ให้ปิดเลขบัตร ศาสนา และที่อยู่ไว้').waitFor();
    api.loseReplyTo = `POST /v1/operator/recoveries/${api.recovery.id}/`;
    if (name === 'ตัดสิน') {
      await fillSeen(cardName);
      await fillApproval();
      await button('ตัดสิน').click();
    } else {
      await button('ปฏิเสธคำขอ').click();
      await field('เหตุผล').fill('ภาพไม่ชัด');
      await dialog().getByRole('button', { name: 'ปฏิเสธคำขอ' }).click();
    }
    await text('คำขอนี้จบแล้ว').waitFor();
    await text('ไม่มีคำขอที่ค้างอยู่').waitFor();
  });

  it('มีคนคัดค้านก่อนตรวจผู้ขอ ต้องตรวจผู้ขอก่อนจึงตัดสินได้', async () => {
    api.recovery.submit({ ...objected, isChecked: false, absentFrom: api.recovery.at(2) });
    await openOperator();
    await openWithKeyboard(/^ร้านสมมติ/);
    await heading('ตรวจผู้ขอ').waitFor();
    expect(await heading('ตรวจผู้คัดค้าน').count()).toBe(0);
    await fillCheck();
    await button('ตรวจชื่อ').click();
    await heading('ตรวจผู้คัดค้าน').waitFor();
  });
});

describe.each([360, 600, 960, 1280])('จอกว้าง %i', (width) => {
  it.each(['normal', 'large'])('ตัวอักษร %s ไม่ล้นและผ่าน WCAG AA', async (size) => {
    const look = async (name: string) => {
      await page.evaluate((value) => {
        document.documentElement.dataset.textSize = value;
      }, size);
      await page.screenshot({
        path: `test-results/ui/recovery-${name}-${width}-${size}.png`,
        fullPage: true,
      });
      await expectAccessible(page);
    };
    await page.setViewportSize({ width, height: 800 });
    await openEnrolled();
    await openFromLock();
    await look('open');
    await sendRequest();
    await text('4821 7730').waitFor();
    await look('code');
    api.recovery.request({ status: 'ready', effectiveAt: api.recovery.at(0) });
    await button('ดูสถานะล่าสุด').click();
    await button('รับร้านคืน').waitFor();
    await look('ready');
    await button('รับร้านคืน').click();
    await field('เบอร์ใหม่ของเจ้าของ').fill(newPhone);
    await button('ส่งรหัสไปเบอร์ใหม่').click();
    await field('รหัสจาก SMS ที่เบอร์ใหม่').waitFor();
    await look('take');

    api.recovery.mine = null;
    api.recovery.notify();
    await open();
    await button('ฉันไม่ได้ขอ').waitFor();
    await look('lock-notice');
    await button('ฉันไม่ได้ขอ').click();
    await look('object');

    api.me = { device: null, owner: null };
    await open();
    await button('เบอร์เจ้าของใช้ไม่ได้แล้ว').click();
    await signInWithNewPhone('เบอร์ใหม่ของเจ้าของ');
    await button('เครื่องหายด้วย ขอร้านคืน').waitFor();
    await look('without-device');

    api.signInAs('otp');
    await open();
    await button('ฉันไม่ได้ขอ').waitFor();
    await look('owner-notice');

    api.recovery.submit();
    await openOperator();
    await button(/^ร้านสมมติ/).waitFor();
    await look('operator-list');
    await openWithKeyboard(/^ร้านสมมติ/);
    await heading('ตรวจผู้ขอ').waitFor();
    await look('operator-check');
    await fillCheck();
    await button('ตรวจชื่อ').click();
    await fillApproval();
    await look('operator-approve');
    api.recovery.submit({
      status: 'objected',
      isChecked: true,
      currentPhone: '+66812345678',
      absentFrom: api.recovery.at(2),
    });
    await button('ย้อนกลับ').click();
    await openWithKeyboard(/^ร้านสมมติ/);
    await heading('ตรวจผู้คัดค้าน').waitFor();
    await look('operator-settle');
    api.recovery.submit({ shop: null, hasDevice: false, device: null });
    await button('ย้อนกลับ').click();
    await openWithKeyboard(/^0898765432/);
    await field('ค้นชื่อร้าน').fill('สมมติ');
    await button('ค้นหาร้าน').click();
    await button('ร้านสมมติ').click();
    await look('operator-link');
  });
});
