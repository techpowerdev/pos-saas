import type { OrderCreate, QuarantineDetail, QuarantinedItem } from '@pos/core';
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
  context = await web.browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    permissions: ['clipboard-read', 'clipboard-write'],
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
const shot = (name: string) =>
  page.screenshot({ path: `test-results/ui/quarantine-${name}.png`, fullPage: true });

function bill(totalSatang: number): OrderCreate {
  const at = '2026-12-24T07:20:00.000Z';
  return {
    shiftId: id(900),
    staffId: id(901),
    channel: 'counter',
    queueNo: null,
    soldAt: at,
    businessDate: '2026-12-24',
    note: null,
    discountApprovedBy: null,
    calcVersion: 1,
    vatRateBp: null,
    serviceChargeBp: 0,
    itemsSatang: totalSatang,
    billDiscountSatang: 0,
    serviceChargeSatang: 0,
    totalSatang,
    vatableGrossSatang: 0,
    exemptSatang: 0,
    vatSatang: 0,
    lines: [
      {
        productId: id(902),
        name: 'ลาเต้เย็น',
        sellBy: 'piece',
        unitName: 'แก้ว',
        modifiers: [],
        trackStock: false,
        unitPriceSatang: totalSatang,
        modifiersSatang: 0,
        qtyMilli: 1000,
        taxCategory: 'vat',
        grossSatang: totalSatang,
        lineDiscountSatang: 0,
        billDiscountSatang: 0,
        serviceChargeSatang: 0,
        netSatang: totalSatang,
      },
    ],
    payments: [
      {
        method: 'promptpay',
        amountSatang: totalSatang,
        tenderedSatang: null,
        confirmedBy: 'staff',
        externalRef: null,
        paidAt: at,
      },
    ],
    document: {
      id: id(903),
      seriesId: id(904),
      docNo: 612,
      docType: 'receipt',
      taxProfileId: id(905),
      rdMachineCode: null,
      issuedAt: at,
    },
  };
}

function add(n: number, errorCode: string, change: Partial<QuarantinedItem> = {}) {
  const totalSatang = 12_000;
  const item: QuarantinedItem = {
    id: id(n),
    type: 'order.create',
    errorCode,
    errorDetail: null,
    deviceLabel: 'แท็บเล็ตเดิม',
    registerName: 'เคาน์เตอร์',
    occurredAt: '2026-12-27T07:20:00.000Z',
    receivedAt: '2026-12-24T07:20:00.000Z',
    staffName: 'ฝน',
    receiptNo: `R01A-${String(n).padStart(6, '0')}`,
    totalSatang,
    ...change,
  };
  const row: QuarantineDetail & { deviceId: string } = {
    item,
    payload: item.type === 'order.create' ? bill(totalSatang) : { openedBy: id(901) },
    existingSoldAt: null,
    deviceId: id(500),
  };
  api.quarantine.push(row);
  return row;
}

async function openAsOwner() {
  api.signInAs('otp');
  await page.goto(web.origin);
  await button(/^บิลที่ต้องตรวจ/).click();
  await heading('บิลที่ต้องตรวจ').waitFor();
}

describe('บิลที่ต้องตรวจ', () => {
  it('เมนูบอกจำนวน รายการบอกยอดที่ยังไม่นับ และรับบิลแล้วหายจากรายการ', async () => {
    add(612, 'wrong_time');
    const used = add(598, 'already_exists', { occurredAt: '2026-12-23T11:05:00.000Z' });
    used.existingSoldAt = '2026-12-23T11:02:00.000Z';
    add(3, 'device_revoked');
    add(2, 'device_revoked');
    await openAsOwner();
    await button('บิลที่ต้องตรวจ (4)').waitFor();
    await page.getByText('4 บิล รวม 480.00 บาท ยังไม่นับในยอดขาย').waitFor();
    await expectAccessible(page);
    await shot('list');

    await button(/^R01A-000612/).click();
    await heading('R01A-000612').waitFor();
    await page.getByText('วันที่ในเครื่องผิด').waitFor();
    await page.getByText('ลาเต้เย็น x 1').waitFor();
    await expectAccessible(page);
    await shot('accept');
    await button('รับบิลนี้').click();
    await page.getByText('บันทึก R01A-000612 แล้ว').waitFor();
    await button('บิลที่ต้องตรวจ (3)').waitFor();
    expect(await button(/^R01A-000612/).count()).toBe(0);
    expect(api.decisions).toEqual([{ action: 'accept', errorCode: 'wrong_time' }]);
  });

  it('เลขเกินที่เครื่องออกได้และขายก่อนเปิดกะ บอกสาเหตุและกดรับได้', async () => {
    add(5000, 'wrong_document_no', { errorDetail: 'document.docNo' });
    add(4, 'wrong_time', { errorDetail: 'shiftId' });
    await openAsOwner();
    await button(/^R01A-000004/).click();
    await page.getByText('เวลาขายในบิลอยู่ก่อนเวลาเปิดกะเกิน 1 วัน').waitFor();
    await button('กลับ').click();
    await button(/^R01A-005000/).click();
    await page.getByText('เลขใบเสร็จมากกว่าที่เครื่องนี้ออกได้จริง').waitFor();
    await button('รับบิลนี้').click();
    await page.getByText('บันทึก R01A-005000 แล้ว').waitFor();
    expect(api.decisions).toEqual([{ action: 'accept', errorCode: 'wrong_document_no' }]);
  });

  it('โต๊ะที่คิดเงินไปแล้วบอกเลขบิลแรก และกดรับได้', async () => {
    add(599, 'ticket_already_paid', { errorDetail: 'R01A-000598' });
    await openAsOwner();
    await button(/^R01A-000599/).click();
    await page.getByText('อยู่ในบิล R01A-000598 แล้ว').waitFor();
    await shot('ticket-already-paid');
    await button('รับบิลนี้').click();
    await page.getByText('บันทึก R01A-000599 แล้ว').waitFor();
    expect(api.decisions).toEqual([{ action: 'accept', errorCode: 'ticket_already_paid' }]);
  });

  it('ก่อนกดรับ เห็นเวลาขายและวันที่ที่ยอดจะเข้าเสมอ มีปีเมื่อต่างปี', async () => {
    const wrongDate = add(3, 'wrong_time', { errorDetail: 'businessDate' });
    (wrongDate.payload as OrderCreate).businessDate = '2020-01-01';
    const wrongYear = add(2, 'wrong_time', { occurredAt: '2027-12-24T07:20:00.000Z' });
    Object.assign(wrongYear.payload as OrderCreate, {
      soldAt: '2027-12-24T07:20:00.000Z',
      businessDate: '2027-12-24',
    });
    add(1, 'device_revoked');
    await openAsOwner();
    await button(/^R01A-000002 24 ธ.ค. 2570/).waitFor();

    await button(/^R01A-000003/).click();
    await page.getByText('วันที่ของยอดขายในบิลไม่ตรงกับเวลาขาย').waitFor();
    await page.getByText('ยอดจะเข้าวันที่ 1 ม.ค. 2563 และเปลี่ยนทีหลังไม่ได้').waitFor();
    await shot('wrong-date');
    await button('กลับ').click();

    await button(/^R01A-000002/).click();
    await page.getByText(/ในเครื่องเป็น 24 ธ.ค. 2570.* แต่เซิร์ฟเวอร์ได้รับเมื่อ 24 ธ.ค. 2569/).waitFor();
    await button('กลับ').click();

    await button('ดูทีละรายการ').click();
    await button(/^R01A-000001/).click();
    await page.getByText('เวลาขาย', { exact: true }).waitFor();
    await page.getByText('ยอดเข้าวันที่', { exact: true }).waitFor();
    await page.getByText('24 ธ.ค. 2569', { exact: true }).waitFor();
  });

  it('บิลที่รับเองไม่ได้ ตรวจอีกครั้งแล้วเห็นสาเหตุล่าสุด และคัดลอกรหัสได้', async () => {
    const row = add(598, 'missing_reference');
    await openAsOwner();
    await button(/^R01A-000598/).click();
    await page.getByText('ข้อมูลที่บิลใช้ยังไม่มีในระบบ').waitFor();
    expect(await button('รับบิลนี้').count()).toBe(0);
    await button(/^คัดลอกรหัส/).click();
    await page.getByText('คัดลอกแล้ว').waitFor();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      `missing_reference ${row.item.id}`,
    );
    await shot('retry');

    row.item = { ...row.item, errorCode: 'already_exists' };
    row.existingSoldAt = '2026-12-23T11:02:00.000Z';
    api.nextDecision = { json: { status: 'quarantined', item: row.item, released: 0 } };
    await button('ตรวจอีกครั้ง').click();
    await page.getByText('ยังไม่ผ่าน ดูสาเหตุล่าสุดด้านล่าง').waitFor();
    await page.getByText(/^เลขนี้มีบิลอื่นใช้แล้วเมื่อ 23/).waitFor();
    // กลับไปแล้วรายการต้องบอกสาเหตุใหม่ด้วย
    await button('กลับ').click();
    await button(/เลขใบเสร็จซ้ำ/).click();
    api.nextDecision = { json: { status: 'applied', item: null, released: 2 } };
    await button('ตรวจอีกครั้ง').click();
    await page.getByText('และอีก 2 รายการที่รอเรื่องนี้ผ่านตาม').waitFor();
  });

  it('รหัสของรายการเปลี่ยนหลังตรวจ ทำต่อกับรหัสใหม่ได้ และข้อความไม่หาย', async () => {
    const row = add(1, 'operation_conflict');
    await openAsOwner();
    await button(/^R01A-000001/).click();
    await button('ตรวจอีกครั้ง').waitFor();
    row.item = { ...row.item, id: id(77), errorCode: 'device_revoked' };
    api.nextDecision = { json: { status: 'quarantined', item: row.item, released: 0 } };
    await button('ตรวจอีกครั้ง').click();
    await button('รับบิลนี้').waitFor();
    await page.getByText('ยังไม่ผ่าน ดูสาเหตุล่าสุดด้านล่าง').waitFor();
    await button('รับบิลนี้').click();
    await page.getByText('บันทึก R01A-000001 แล้ว').waitFor();
    expect(api.quarantine).toEqual([]);
  });

  it('ปิดเรื่องต้องเลือกเหตุผล และเหตุผลอื่นต้องพิมพ์', async () => {
    await page.setViewportSize({ width: 360, height: 640 });
    add(598, 'already_exists');
    await openAsOwner();
    await expectAccessible(page);
    await button(/^R01A-000598/).click();
    await button('ปิดเรื่อง ไม่นับเป็นยอดขาย').click();
    await heading('ปิดเรื่องโดยไม่นับ').waitFor();
    const submit = button('ปิดเรื่อง');
    expect(await submit.getAttribute('aria-disabled')).toBe('true');
    await button('เหตุผลอื่น').click();
    expect(await submit.getAttribute('aria-disabled')).toBe('true');
    await page.getByLabel('บอกเหตุผล').fill('ลองระบบ');
    await expectAccessible(page);
    await shot('dismiss');
    await submit.click();
    await page.getByText('ปิดเรื่อง R01A-000598 แล้ว ไม่นับเป็นยอดขาย').waitFor();
    await page.getByText('ไม่มีบิลที่ต้องตรวจ').waitFor();
    expect(api.decisions).toEqual([{ action: 'dismiss', reason: 'other', note: 'ลองระบบ' }]);
  });

  it('รับบิลค้างของเครื่องที่ถูกถอดทั้งหมด ทำต่อเองจนครบ', async () => {
    add(3, 'device_revoked');
    add(2, 'device_revoked');
    add(1, 'device_revoked', { type: 'shift.open', receiptNo: null, totalSatang: null });
    await openAsOwner();
    await button('ดูทีละรายการ').click();
    await heading('ค้างจาก แท็บเล็ตเดิม').waitFor();
    await button(/^เปิดกะ/).click();
    await button('รับรายการนี้').waitFor();
    await button('ปิดเรื่อง ไม่บันทึกรายการนี้').click();
    await page.getByText('บิลที่ขายในกะนี้จะรับเข้าระบบไม่ได้').waitFor();
    await button('กลับไปดูรายการ').click();
    await button('กลับ').click();
    await heading('ค้างจาก แท็บเล็ตเดิม').waitFor();
    await button('กลับ').click();

    api.nextDecision = { json: { accepted: 1, failed: 0, remaining: 2, released: 0 } };
    await button('รับทั้งหมด 2 บิล และอีก 1 รายการ').click();
    await page.getByText('รับแล้ว 4 รายการ').waitFor();
    const target = { deviceId: id(500), lastId: id(3) };
    expect(api.decisions).toEqual([target, target]);
  });

  it('เงินเข้า-ออกที่ถูกกักบอกยอด เหตุผล และสาเหตุ แล้วกดรับได้', async () => {
    const row = add(1, 'wrong_time', {
      type: 'cash.move',
      errorDetail: 'shiftId',
      receiptNo: null,
      totalSatang: null,
    });
    row.payload = {
      shiftId: id(900),
      staffId: id(901),
      kind: 'pay_out',
      amountSatang: 8550,
      reason: 'other',
      note: 'ค่าส่งของ',
      afterCount: false,
    };
    await openAsOwner();
    await button(/^เงินเข้า-ออกลิ้นชัก/).click();
    await page.getByText('เวลาที่บันทึกอยู่ก่อนเวลาเปิดกะเกิน 1 วัน').waitFor();
    await page.getByText('เงินออก: อื่น ๆ (ค่าส่งของ)').waitFor();
    await page.getByText('85.50', { exact: true }).waitFor();
    await expectAccessible(page);
    await button('รับรายการนี้').click();
    await page.getByText('ไม่มีบิลที่ต้องตรวจ').waitFor();
  });

  it('ใบคืนเงินที่ถูกกักบอกยอด วิธี เหตุผล และสาเหตุของใบคืน', async () => {
    const payload = {
      orderId: id(902),
      shiftId: id(900),
      kind: 'refund',
      reason: 'changed_mind',
      method: 'cash',
      staffId: id(901),
      approvedBy: id(901),
      refundedAt: '2026-12-24T10:00:00.000Z',
      businessDate: '2026-12-24',
      totalSatang: 11_500,
      lines: [
        {
          lineNo: 1,
          qtyMilli: 1000,
          netSatang: 11_500,
          restock: false,
          refundedQtyMilli: 0,
          refundedSatang: 0,
        },
      ],
      document: {
        id: id(903),
        seriesId: id(904),
        docNo: 7,
        taxProfileId: id(905),
        issuedAt: '2026-12-24T10:00:00.000Z',
      },
    };
    const item = { type: 'refund.create', totalSatang: 11_500 };
    add(1, 'approval_required', { ...item, receiptNo: 'V01A-000007' }).payload = payload;
    add(2, 'refund_exceeds_order', { ...item, receiptNo: 'V01A-000008' }).payload = payload;
    await openAsOwner();
    await button(/^V01A-000008/).click();
    await page.getByText('อาจถูกคืนไปแล้วจากอีกเครื่อง').waitFor();
    await page.getByText('คืนเงินสด, ลูกค้าเปลี่ยนใจ').waitFor();
    await button('ตรวจอีกครั้ง').waitFor();
    await expectAccessible(page);
    await button('ปิดเรื่อง ไม่บันทึกรายการนี้').click();
    await button('ไม่ได้เกิดขึ้นจริง').click();
    await button('ปิดเรื่อง').click();
    await page.getByText('ปิดเรื่อง V01A-000008 แล้ว ไม่หักจากยอดขาย').waitFor();

    await button(/^V01A-000007/).click();
    await page.getByText('ระบบจะบันทึกคุณเป็นผู้อนุมัติ').waitFor();
    await button('รับรายการนี้').click();
    await page.getByText('ไม่มีบิลที่ต้องตรวจ').waitFor();
    expect(api.decisions.at(-1)).toEqual({ action: 'accept', errorCode: 'approval_required' });
  });

  it('สาเหตุและชนิดงานที่แอปรุ่นนี้ไม่รู้จักยังเปิดดูได้', async () => {
    add(1, 'added_later', { type: 'added.later', receiptNo: null, totalSatang: null });
    add(2, 'invalid_payload', { receiptNo: null, totalSatang: null, staffName: null });
    (api.quarantine[1] as QuarantineDetail).payload = 'ข้อความ';
    await openAsOwner();
    await button(/^รายการอื่น/).click();
    await page.getByText('ระบบตรวจไม่ผ่าน').waitFor();
    await button('กลับ').click();
    await button(/^บิลที่อ่านเลขไม่ได้/).click();
    await page.getByText('ระบบอ่านข้อมูลไม่ได้').waitFor();
    await button('ตรวจอีกครั้ง').waitFor();
  });

  it('มีคนจัดการไปก่อน หรือเน็ตหลุด บอกตามจริงและไม่ค้าง', async () => {
    add(1, 'wrong_time');
    await openAsOwner();
    await button(/^R01A-000001/).click();
    await button('รับบิลนี้').waitFor();
    api.online = false;
    await button('รับบิลนี้').click();
    await page.getByText('ต่อเซิร์ฟเวอร์ไม่ได้').waitFor();
    api.online = true;
    api.nextDecision = FakeApi.refuse(409, 'quarantine_resolved', 'รายการนี้มีคนจัดการไปแล้ว');
    api.quarantine = [];
    await button('รับบิลนี้').click();
    await page.getByText('รายการนี้มีคนจัดการไปแล้ว').waitFor();
    await page.getByText('ไม่มีบิลที่ต้องตรวจ').waitFor();
  });

  it('รายการยาวดูเพิ่มได้ และจอกว้างไม่ล้น', async () => {
    await page.setViewportSize({ width: 1280, height: 800 });
    for (let n = 60; n > 0; n--) add(n, 'wrong_time');
    await openAsOwner();
    await button('ดูเพิ่ม').click();
    await button(/^R01A-000001/).waitFor();
    expect(await button(/^R01A-/).count()).toBe(60);
    expect(await button('ดูเพิ่ม').count()).toBe(0);
    await expectAccessible(page);
  });
});

it('คนขายเห็นจำนวนที่ตรวจไม่ผ่านในป้ายรอส่งตามเซิร์ฟเวอร์ และหายเมื่อเจ้าของจัดการครบ', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  api.staff.push({ id: id(12), name: 'ฝน', role: 'cashier', pin: '7316' });
  await page.goto(web.origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await page.getByLabel('รหัสจับคู่ 8 หลัก').fill(pairingCode);
  await button('จับคู่เครื่อง').click();
  await heading('ใครกำลังขาย').waitFor();
  const sync = () => page.evaluate(`import('/src/sync/index.ts').then((sync) => sync.syncNow())`);
  api.shopData = await page.evaluate(`(async () => {
    const data = await import('/src/storage-test-data.ts');
    const { shopData } = await import('/src/sale-test-data.ts');
    return shopData('vat', data.testId(1, 1), 0);
  })()`);
  api.quarantined = 2;
  expect(await sync()).toBe(true);
  await button(/^ฝน/).click();
  for (const digit of '7316') await button(digit).click();
  await button('ส่งครบแล้ว ต้องดูแล').click();
  const panel = page.getByRole('dialog', { name: 'การส่งข้อมูล' });
  await panel.getByText('มี 2 รายการที่ระบบตรวจไม่ผ่าน').waitFor();
  await expectAccessible(page);
  await shot('cashier');

  api.quarantined = 1;
  await sync();
  await panel.getByText('มี 1 รายการที่ระบบตรวจไม่ผ่าน').waitFor();
  api.quarantined = 0;
  await sync();
  await panel.getByText('รายการที่ระบบตรวจไม่ผ่าน').waitFor({ state: 'detached' });
  await panel.getByRole('button', { name: 'ปิด' }).click();
  await button('ส่งครบแล้ว').waitFor();
});

describe('แถบแจ้งบิลที่ต้องตรวจ', () => {
  const reminder = () => page.getByRole('region', { name: 'เตือนบิลที่ต้องตรวจ' });
  const List = 'GET /v1/sync/quarantine';
  const open = async () => {
    api.signInAs('otp');
    await page.goto(web.origin);
    await heading('เครื่องขาย').waitFor();
  };

  it('อยู่ทุกหน้าของเจ้าของ กดแล้วไปตรวจ และหายเมื่อจัดการครบ', async () => {
    add(612, 'wrong_time');
    await open();
    await reminder().getByText('มีบิลที่ต้องตรวจ 1 บิล รวม 120.00 บาท ยังไม่นับในยอดขาย').waitFor();
    const menu = page.getByRole('navigation', { name: 'เมนูเจ้าของ' }).getByRole('button');
    for (const name of await menu.allInnerTexts()) {
      await menu.getByText(name, { exact: true }).click();
      const isReview = name.startsWith('บิลที่ต้องตรวจ');
      await reminder().waitFor({ state: isReview ? 'detached' : 'visible' });
    }
    await reminder().getByRole('button', { name: 'ไปตรวจ' }).click();
    await heading('บิลที่ต้องตรวจ').waitFor();
    await button(/^R01A-000612/).click();
    await button('รับบิลนี้').click();
    await page.getByText('บันทึก R01A-000612 แล้ว').waitFor();
    await button('เครื่องขาย').click();
    await heading('เครื่องขาย').waitFor();
    expect(await reminder().count()).toBe(0);
  });

  it('ออกจากหน้าตรวจก่อนรายการโหลดใหม่เสร็จ แถบก็ยังหาย', async () => {
    add(612, 'wrong_time');
    await openAsOwner();
    await button(/^R01A-000612/).click();
    await button('รับบิลนี้').waitFor();
    const { promise, resolve } = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<void>();
    await context.route('**/v1/sync/quarantine', async (route) => {
      asked.resolve();
      await promise;
      await route.fallback();
    });
    await button('รับบิลนี้').click();
    await asked.promise;
    await button('เครื่องขาย').click();
    await reminder().waitFor();
    resolve();
    await reminder().waitFor({ state: 'detached' });
  });

  it('ขึ้นเองภายใน 5 นาที และทันทีที่กลับมาเปิดแอป', async () => {
    await page.clock.install();
    await open();
    expect(await reminder().count()).toBe(0);
    add(1, 'wrong_time');
    await page.clock.runFor(5 * 60_000);
    await reminder().getByText('1 บิล').waitFor();
    add(2, 'wrong_time');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await reminder().getByText('2 บิล รวม 240.00 บาท').waitFor();
  });

  it('ถามไม่สำเร็จคงค่าเดิม ไม่บอกว่าไม่มีบิล', async () => {
    await page.clock.install();
    add(1, 'wrong_time');
    await open();
    await reminder().waitFor();
    api.overrides.set(List, FakeApi.refuse(500, 'internal', 'ระบบขัดข้อง'));
    const failed = page.waitForResponse((response) => response.status() === 500);
    await page.clock.runFor(5 * 60_000);
    await failed;
    await reminder().getByText('1 บิล').waitFor();
  });

  it('ไม่มีบิลแต่มีรายการอื่น บอกจำนวนโดยไม่บอกยอด', async () => {
    add(1, 'missing_reference', { type: 'shift.open' });
    await open();
    await reminder().getByText('มีรายการที่ต้องตรวจ 1 รายการ').waitFor();
    expect(await reminder().getByText('บาท').count()).toBe(0);
  });

  it('หน้าขายไม่มีแถบ เพราะต้องเหลือที่ให้ขาย', async () => {
    add(1, 'wrong_time');
    await page.goto(web.origin);
    await button('จับคู่เครื่องนี้กับร้าน').click();
    await page.getByLabel('รหัสจับคู่ 8 หลัก').fill(pairingCode);
    await button('จับคู่เครื่อง').click();
    await button(/^เจ้าของสมมติ/).click();
    for (const digit of '482915') await button(digit).click();
    await reminder().waitFor();
    await button('ขาย').click();
    await reminder().waitFor({ state: 'detached' });
  });

  it.each(
    [360, 600, 1280].flatMap((width) =>
      (['normal', 'large'] as const).map((size) => ({ width, size })),
    ),
  )('จอ $width px ตัวหนังสือ $size ไม่ล้นและใช้ได้ทุกคน', async ({ width, size }) => {
    await page.setViewportSize({ width, height: 800 });
    for (const n of [1, 2, 3]) add(n, 'wrong_time', { totalSatang: 123_456_700 });
    add(4, 'missing_reference', { type: 'shift.open' });
    await open();
    await page.evaluate((value) => {
      document.documentElement.dataset.textSize = value;
    }, size);
    await reminder().getByText('3 บิล และอีก 1 รายการ').waitFor();
    await expectAccessible(page);
    await shot(`reminder-${width}-${size}`);
  });
});
