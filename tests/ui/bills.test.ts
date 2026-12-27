import { randomUUID } from 'node:crypto';
import {
  calculateBill,
  type OrderCreate,
  type PullResponse,
  type RefundCreate,
  type ServerBill,
} from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testId } from '../../apps/web/src/storage-test-data.ts';
import type { Operation } from '../../apps/web/src/sync/index.ts';
import { FakeApi, pairingCode } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';

const CASHIER_ID = '00000000-0000-4000-8000-000000000012';
const CASHIER_PIN = '7316';
const OWNER_PIN = '482915';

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
    viewport: { width: 1280, height: 900 },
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
const pinDialog = () => page.getByRole('dialog', { name: 'ให้เจ้าของใส่ PIN' });
const listPane = () => page.getByRole('region', { name: 'รายการบิล' });
const openPane = () => page.getByRole('region', { name: 'บิลที่เลือก' });
const row = (documentNo: string) => listPane().getByRole('button', { name: documentNo });
const shot = (name: string) =>
  page.screenshot({ path: `test-results/ui/bills-${name}.png`, fullPage: true });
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
const refunds = async () =>
  (await operations('refund.create')).map(({ payload }) => payload as unknown as RefundCreate);
const setOnline = async (online: boolean) => {
  api.online = online;
  await context.setOffline(!online);
};

type Goods = { name: string; satang: number; qtyMilli?: number; weight?: boolean; track?: boolean };
type Sale = {
  method?: 'cash' | 'promptpay' | 'card';
  discountSatang?: number;
  /** นาฬิกาเร็วไปเท่านี้ตอนขาย */
  minutesFast?: number;
};
/** ปิดบิลด้วยโค้ดเดียวกับหน้าขาย ต้องเปิดหน้าขายหรือหน้าบิลอยู่ */
function sell(goods: Goods[], change: Sale = {}): Promise<string> {
  const { method = 'cash', discountSatang = 0, minutesFast = 0 } = change;
  const discount = discountSatang ? { type: 'amount' as const, satang: discountSatang } : null;
  const lines = goods.map(({ name, satang, qtyMilli = 1000, weight, track = true }, index) => ({
    id: index + 1,
    productId: testId(6, index + 1),
    name,
    sellBy: weight ? 'weight' : 'piece',
    unitName: weight ? 'กก.' : 'ชิ้น',
    taxCategory: 'vat' as const,
    unitPriceSatang: satang,
    modifiersSatang: 0,
    qtyMilli,
    trackStock: track,
  }));
  const { totalSatang } = calculateBill({ lines, vatRateBp: 700, ...(discount && { discount }) });
  const soldAt = new Date(Date.now() + minutesFast * 60_000).toISOString();
  const tenderedSatang = method === 'cash' ? totalSatang : null;
  const checkout = {
    opId: randomUUID(),
    orderId: randomUUID(),
    documentId: randomUUID(),
    soldAt,
    staffId: CASHIER_ID,
    totalSatang,
    discountApprovedBy: null,
    cart: { lines, channel: 'takeaway', discount, approval: null },
    payments:
      totalSatang === 0
        ? []
        : [{ method, amountSatang: totalSatang, tenderedSatang, paidAt: soldAt }],
  };
  return run(`return (await sync.closeBill(database, ${JSON.stringify(checkout)})).documentNo;`);
}

async function enter(name = 'ฝน', pin = CASHIER_PIN) {
  await button(new RegExp(`^${name}`)).click();
  for (const digit of pin) await button(digit).click();
  await button('บิล').waitFor();
}
/** จับคู่และรับข้อมูลร้าน `float` คือเงินทอนตั้งต้น ไม่ใส่คือยังไม่เปิดกะ */
async function openShop(float?: string[]) {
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
  await heading('เปิดกะ').waitFor();
  if (!float) return;
  await pauseTaps();
  for (const digit of float) await button(digit).click();
  await button('เปิดกะและเริ่มขาย').click();
  await page.getByRole('textbox', { name: 'ค้นหาสินค้า' }).waitFor();
  await pauseTaps();
}
const typeOwnerPin = async (pin = OWNER_PIN) => {
  await pinDialog().getByText('PIN 6 หลัก').waitFor();
  for (const digit of pin) {
    await pinDialog().getByRole('button', { name: digit, exact: true }).click();
  }
};
const openRefund = async (documentNo: string) => {
  await row(documentNo).click();
  await openPane().getByRole('heading', { name: documentNo, exact: true }).waitFor();
  await pauseTaps();
  await button('คืนเงิน').click();
  await heading(`คืนเงิน ${documentNo}`).waitFor();
  await pauseTaps();
};
const FRESH = 'ยังไม่ได้ทำ หรือขายต่อได้';
const USED = 'ทำหรือใช้ไปแล้ว';
const payout = () => page.getByRole('status').filter({ hasText: 'บันทึกการคืนเงินแล้ว' });

const shopping: Goods[] = [
  { name: 'ลาเต้เย็น', satang: 6500, qtyMilli: 2000, track: false },
  { name: 'ครัวซองต์', satang: 9000 },
  { name: 'น้ำดื่ม', satang: 5000 },
];

describe.each([true, false])('คืนเงิน (มีเน็ต: %s)', (online) => {
  it('คืนบางรายการแล้วคืนที่เหลือ เงินรวมเท่าบิล สรุปกะหักเงินสด และส่งขึ้นเซิร์ฟเวอร์ครบ', async () => {
    await openShop(['1', '0', '00']);
    await setOnline(online);
    const bill = await sell(shopping);
    await button('บิล').click();
    await openRefund(bill);
    await button('เพิ่มจำนวน ลาเต้เย็น').click();
    await button('เพิ่มจำนวน น้ำดื่ม').click();
    await button('ลูกค้าเปลี่ยนใจ').click();
    await button(FRESH).click();
    await button('คืนเงินสด 115.00').click();
    expect(await pinDialog().innerText()).toContain(`คืนเงินสด บิล ${bill}`);
    expect(await pinDialog().innerText()).toContain('115.00');
    await typeOwnerPin();
    await payout().waitFor();
    expect(await payout().innerText()).toMatch(
      /จ่ายเงินสดคืนลูกค้า\s+115\.00\s+ใบคืนเงิน V01A-000001\s+อ้างบิล R01A-000001 อนุมัติโดย /,
    );
    await button('ดูใบคืนเงิน').click();
    const slip = page.getByRole('dialog', { name: 'ใบคืนเงิน' });
    await slip.getByText('รวมคืน 115.00').waitFor();
    expect(await slip.getByRole('listitem').allInnerTexts()).toEqual(
      expect.arrayContaining(['ใบคืนเงิน', `อ้างบิล ${bill}`, '1 ลาเต้เย็น 65.00']),
    );
    await button('ปิด').click();
    await pauseTaps();
    await button('เสร็จแล้ว').click();
    await row(bill).getByText('คืนบางส่วน').waitFor();

    await openRefund(bill);
    expect(await openPane().innerText()).toMatch(/น้ำดื่ม\s+คืนครบแล้ว/);
    await button('ทั้งหมดที่เหลือ').click();
    await button('โอนคืน').click();
    await button('สินค้ามีปัญหา').click();
    expect(await button(USED).getAttribute('aria-pressed')).toBe('true');
    await button('ลูกค้าเปลี่ยนใจ').click();
    expect(await button(USED).getAttribute('aria-pressed')).toBe('false');
    await button('โอนคืน 155.00').click();
    expect(await page.getByRole('dialog').count()).toBe(0);
    await button('สินค้ามีปัญหา').click();
    await button('โอนคืน 155.00').click();
    await typeOwnerPin();
    await payout().getByText('โอนคืนลูกค้าในแอปธนาคาร').waitFor();
    await pauseTaps();
    await button('เสร็จแล้ว').click();
    await row(bill).getByText('คืนแล้ว').waitFor();
    await row(bill).click();
    await page.getByText('คืนเงินบิลนี้ครบแล้ว').waitFor();
    expect(await button('คืนเงิน').count()).toBe(0);

    const owner = api.staff.find(({ role }) => role === 'owner')?.id;
    expect(await refunds()).toMatchObject([
      {
        kind: 'refund',
        method: 'cash',
        reason: 'changed_mind',
        staffId: CASHIER_ID,
        approvedBy: owner,
        totalSatang: 11_500,
        lines: [
          { lineNo: 1, qtyMilli: 1000, netSatang: 6500, restock: true, refundedQtyMilli: 0 },
          { lineNo: 3, qtyMilli: 1000, netSatang: 5000, restock: true, refundedQtyMilli: 0 },
        ],
        document: { docNo: 1 },
      },
      {
        kind: 'refund',
        method: 'transfer',
        reason: 'defective',
        totalSatang: 15_500,
        lines: [
          {
            lineNo: 1,
            qtyMilli: 1000,
            restock: false,
            refundedQtyMilli: 1000,
            refundedSatang: 6500,
          },
          { lineNo: 2, qtyMilli: 1000, restock: false, refundedQtyMilli: 0 },
        ],
        document: { docNo: 2 },
      },
    ]);

    // ปิดแอปแล้วเปิดใหม่ยังอยู่ ตั้งต้น 1,000 + ขาย 270 - คืนเงินสด 115 โอนคืนไม่ออกจากลิ้นชัก
    await setOnline(true);
    await page.reload();
    await enter();
    await button('กะ').click();
    await page.getByLabel('จำนวน ธนบัตร 1,000 บาท', { exact: true }).fill('1');
    await page.getByLabel('จำนวน ธนบัตร 100 บาท', { exact: true }).fill('1');
    await page.getByLabel('จำนวน เหรียญ 5 บาท', { exact: true }).fill('11');
    await pauseTaps();
    await button('ยืนยันยอดที่นับ').click();
    await heading('ผลการนับ').waitFor();
    expect(await main()).toMatch(/ขายเงินสด\s+270\.00\s+คืนเงินสด\s+\u2212115\.00\s+ควรมี\s+1,155\.00/);
    await page.getByText('ครบพอดี').waitFor();
    await pauseTaps();
    await page.getByRole('main').getByRole('button', { name: 'ปิดกะ' }).click();
    await heading('ปิดกะแล้ว').waitFor();
    const summary = await main();
    expect(summary).toContain('คืนเงิน 2 ใบ \u2212270.00');
    expect(summary).toMatch(
      /V01A-000001 จาก R01A-000001[\s\S]*โดย ฝน อนุมัติโดย [\s\S]*คืนเงินสด, ลูกค้าเปลี่ยนใจ[\s\S]*\u2212115\.00/,
    );
    expect(summary).toContain('ใช้ PIN เจ้าของ 2 ครั้ง');
    expect(summary).toMatch(/คืนเงิน V01A-000002 อนุมัติโดย .*\s+\u2212155\.00/);
    expect(await run('return sync.syncNow();')).toBe(true);
    for (const { opId } of await operations('refund.create')) {
      expect(api.received.get(opId)?.payload).not.toHaveProperty('refundedBill');
    }
    expect([...api.received.values()].filter(({ type }) => type === 'refund.create')).toHaveLength(
      2,
    );
  });
});

it('แก้ชื่อร้านแล้วใบใหม่ใช้ชื่อใหม่แม้ไม่มีเน็ต ส่วนใบเก่าและใบจากแอปรุ่นก่อนเป็นชื่อเดิม', async () => {
  await openShop(['0']);
  const first = 'ร้านของชำสมมติ';
  const rename = async (name: string) => {
    api.rename(name);
    expect(await run('return sync.syncNow();')).toBe(true);
  };
  /** ชื่อบนใบเสร็จและใบคืนเงินทุกใบ ตามลำดับที่ออก */
  const names = () =>
    run<string[]>(`
      const rows = (await database.operations.toArray()).filter((row) => row.document);
      return Promise.all(rows.map(async ({ type, opId }) => {
        const read = type === 'order.create' ? sync.readReceiptSource : sync.readRefundSlipSource;
        return (await read(database, opId)).shopName;
      }));`);
  const bill = await sell(shopping);
  await sell(shopping);
  // บิลที่แอปรุ่นก่อนบันทึกไว้ไม่มีชื่อในเนื้อหา
  await run(`await database.operations.toCollection().modify((row) => {
    if (row.document?.docNo === 1) delete row.payload.document.shopName;
  });`);
  expect(await names()).toEqual([first, first]);
  await rename('ชื่อสอง');
  await sell(shopping);
  await rename('ชื่อสาม');
  await setOnline(false);
  await sell(shopping);

  await button('บิล').click();
  await openRefund(bill);
  await button('ทั้งบิล').click();
  await button('ทำผิดรายการ').click();
  await button(FRESH).click();
  await button('คืนเงินสด 270.00').click();
  await typeOwnerPin();
  await payout().waitFor();
  await button('ดูใบคืนเงิน').click();
  const slip = page.getByRole('dialog', { name: 'ใบคืนเงิน' });
  await slip.getByText('รวมคืน 270.00').waitFor();
  expect((await slip.getByRole('listitem').allInnerTexts())[0]).toBe('ชื่อสาม');
  expect(await names()).toEqual([first, first, 'ชื่อสอง', 'ชื่อสาม', 'ชื่อสาม']);
});

it('แก้ข้อมูลผู้เสียภาษีแล้วใบใหม่ใช้ข้อมูลใหม่แม้ไม่มีเน็ต ส่วนใบเก่าเป็นข้อมูลเดิม', async () => {
  const first = { legalName: 'บริษัท สมมติ จำกัด', taxId: '1234567890121', address: 'ที่อยู่หนึ่ง' };
  await openShop(['0']);
  const change = async (details: Partial<typeof first>) => {
    expect(api.changeVatDetails(details).status).toBeUndefined();
    expect(await run('return sync.syncNow();')).toBe(true);
  };
  /** ข้อมูลบนใบเสร็จและใบคืนเงินทุกใบ ตามลำดับที่ออก */
  const sellers = () =>
    run<unknown[]>(`
      const rows = (await database.operations.toArray()).filter((row) => row.document);
      return Promise.all(rows.map(async ({ type, opId }) => {
        const read = type === 'order.create' ? sync.readReceiptSource : sync.readRefundSlipSource;
        const { legalName, taxId, address } = (await read(database, opId)).taxProfile;
        return { legalName, taxId, address };
      }));`);
  api.taxProfile = { vatRegistered: true, ...first };
  await change(first);
  const bill = await sell(shopping);
  const second = { ...first, address: 'ที่อยู่สอง' };
  await change({ address: second.address });
  await sell(shopping);
  const third = { ...second, legalName: 'ชื่อสาม', taxId: '0000000000001' };
  await change({ legalName: third.legalName, taxId: third.taxId });
  await setOnline(false);
  await sell(shopping);

  await button('บิล').click();
  await openRefund(bill);
  await button('ทั้งบิล').click();
  await button('ทำผิดรายการ').click();
  await button(FRESH).click();
  await button('คืนเงินสด 270.00').click();
  await typeOwnerPin();
  await payout().waitFor();
  await button('ดูใบคืนเงิน').click();
  const slip = page.getByRole('dialog', { name: 'ใบคืนเงิน' });
  await slip.getByText('รวมคืน 270.00').waitFor();
  expect((await slip.getByRole('listitem').allInnerTexts()).join()).toContain('ที่อยู่สอง');
  expect(await sellers()).toEqual([first, second, third, third]);
});

it('ไม่เลือกรายการ เหตุผล หรือสภาพของ หรือไม่ใส่ PIN คืนไม่ได้ และเลขไม่ถูกใช้', async () => {
  await openShop(['0']);
  const bill = await sell(shopping, { method: 'promptpay' });
  await button('บิล').click();
  await openRefund(bill);
  await button('โอนคืน 0.00').click();
  await page.getByText('เลือกรายการที่จะคืนก่อน').waitFor();
  await page.getByText('เลือกเหตุผลก่อนคืนเงิน').waitFor();
  await page.getByText('เลือกว่าของที่คืนทำหรือใช้ไปแล้วหรือยัง').waitFor();
  await button('ทั้งบิล').click();
  await button('ทำผิดรายการ').click();
  await button('โอนคืน 270.00').click();
  expect(await pinDialog().count()).toBe(0);
  await button(FRESH).click();
  await button('โอนคืน 270.00').click();
  // เครื่องสแกนพิมพ์ลงช่อง PIN ไม่ได้
  await page.keyboard.type(OWNER_PIN);
  await page.keyboard.press('Enter');
  await typeOwnerPin('111111');
  await page.getByText('PIN ไม่ถูกต้อง').waitFor();
  await pinDialog().getByRole('button', { name: 'ปิด', exact: true }).click();
  expect(await operations('refund.create')).toEqual([]);
  await pauseTaps();
  await button('โอนคืน 270.00').click();
  await typeOwnerPin();
  await payout().getByText('V01A-000001').waitFor();
  expect(await refunds()).toMatchObject([{ kind: 'void', document: { docNo: 1 } }]);
});

it('เจ้าของใช้เครื่องอยู่ก็ต้องใส่ PIN และบิลที่ทำอยู่กับบิลที่พักไม่เปลี่ยน', async () => {
  await openShop(['0']);
  const bill = await sell(shopping);
  const product = (name: string) =>
    page.getByRole('region', { name: 'สินค้า' }).getByRole('button', { name });
  await product('โซดา').click();
  await button('พักบิล').click();
  await button('พักไว้ 1 บิล เปิดดู').waitFor();
  await product('ปลาเส้น').click();
  await button('รับเงิน 10.00').waitFor();
  await button('เปลี่ยนคนขาย').click();
  const owner = api.staff.find(({ role }) => role === 'owner')?.name ?? '';
  await enter(owner, OWNER_PIN);
  await button('บิล').click();
  await openRefund(bill);
  await button('ทั้งบิล').click();
  await button('คิดเงินผิด').click();
  await button(FRESH).click();
  await button('คืนเงินสด 270.00').click();
  await typeOwnerPin();
  await payout().waitFor();
  await button('ขาย').click();
  await button('รับเงิน 10.00').waitFor();
  await button('พักไว้ 1 บิล เปิดดู').waitFor();
});

it('ยังไม่เปิดกะ ดูบิลได้แต่คืนไม่ได้ และพาไปเปิดกะ', async () => {
  await openShop(['0']);
  const bill = await sell(shopping);
  await run(`await database.state.delete('shift');`);
  await button('บิล').click();
  await row(bill).click();
  await page.getByText('เปิดกะก่อนจึงคืนเงินได้').waitFor();
  expect(await button('คืนเงิน').count()).toBe(0);
  await pauseTaps();
  await button('ไปหน้าขายเพื่อเปิดกะ').click();
  await heading('เปิดกะ').waitFor();
});

it('ไม่ได้ต่อเน็ตครบ 2 วันและค่าสมาชิกหมดแล้ว ยังคืนเงินได้', async () => {
  await openShop(['0']);
  const bill = await sell(shopping, { method: 'card' });
  await setOnline(false);
  await run(`const record = await database.readState('sync');
    await database.writeState('sync', { ...record, offlineMs: ${2 * 86_400_000} });
    const context = await database.readState('context');
    await database.writeState('context', { ...context,
      entitlement: { plan: 'month', paidUntil: '2026-01-01', graceDays: 7 } });`);
  await page.getByText('ต่อเน็ตก่อนเปิดบิลใหม่').or(page.getByText('หมดอายุ')).first().waitFor();
  await button('บิล').click();
  await openRefund(bill);
  await button('ทั้งบิล').click();
  await button('ทำผิดรายการ').click();
  await button(USED).click();
  await button('คืนเข้าบัตร 270.00').click();
  await typeOwnerPin();
  await payout().getByText('ทำรายการคืนที่เครื่องรูดบัตร').waitFor();
});

it('ลดท้ายบิลแล้วคืนตามที่จ่ายจริง ของชั่งคืนทั้งหมด และบิล 0 บาทยกเลิกได้', async () => {
  await openShop(['0']);
  const goods = [
    { name: 'สบู่', satang: 10_000 },
    { name: 'กล้วย', satang: 5000, weight: true, qtyMilli: 1000 },
  ];
  const discounted = await sell(goods, { discountSatang: 1500 });
  const free = await sell(goods, { discountSatang: 15_000 });
  await button('บิล').click();
  await openRefund(discounted);
  await button('เพิ่มจำนวน สบู่').click();
  await button('คืนเงินสด 90.00').waitFor();
  await button('คืน 1 กก.').click();
  await button('คืนเงินสด 135.00').waitFor();
  await button('กลับ').click();
  await pauseTaps();
  await openRefund(free);
  await button('ทั้งบิล').click();
  await button('ทำผิดรายการ').click();
  await button(FRESH).click();
  await button('คืนเงินสด 0.00').click();
  await typeOwnerPin();
  await payout().getByText('ไม่มีเงินที่ต้องคืน').waitFor();
  expect(await refunds()).toMatchObject([{ kind: 'void', totalSatang: 0 }]);
});

it('ค้นด้วยเลขบิล ดูบิลเก่ากว่าหน้าแรก และบอกเมื่อไม่พบ', async () => {
  await openShop(['0']);
  for (let index = 0; index < 52; index += 1) await sell([{ name: 'น้ำ', satang: 700 }]);
  await button('บิล').click();
  await row('R01A-000052').waitFor();
  expect(await listPane().getByRole('listitem').count()).toBe(50);
  await button('ดูบิลเก่ากว่านี้').click();
  await row('R01A-000001').waitFor();
  const search = page.getByLabel('ค้นเลขบิล', { exact: true });
  for (const [typed, found] of [
    ['7', 'R01A-000007'],
    ['r01a-000021', 'R01A-000021'],
  ] as const) {
    await search.fill(typed);
    await expect.poll(() => listPane().getByRole('listitem').count()).toBe(1);
    await row(found).waitFor();
  }
  await search.fill('999');
  await page.getByText('ไม่พบบิล 999 ในเครื่องนี้').waitFor();
});

it('ใบคืนยังเปิดดูได้หลังบิลเดิมถูกล้างจากเครื่อง และสต๊อกบนเครื่องกลับเข้าครั้งเดียว', async () => {
  await openShop(['0']);
  await sell(shopping);
  const opId = await run<string>(`
    const [bill] = (await database.operations.toArray()).filter(({ type }) => type === 'order.create');
    const shift = await sync.readShift(database);
    const request = {
      opId: crypto.randomUUID(), refundId: crypto.randomUUID(), documentId: crypto.randomUUID(),
      orderId: bill.entityId, shiftId: shift.id, staffId: '${CASHIER_ID}', approvedBy: '${CASHIER_ID}',
      refundedAt: new Date().toISOString(), method: 'cash', reason: 'wrong_item', restock: true,
      lines: [{ lineNo: 2, qtyMilli: 1000 }], totalSatang: 9000,
    };
    const first = await sync.recordRefund(database, request);
    const again = await sync.recordRefund(database, request);
    if (again.documentNo !== first.documentNo) throw new Error('สั่งซ้ำได้คนละใบ');
    const twice = await sync.recordRefund(database, { ...request, opId: crypto.randomUUID() })
      .then(() => 'recorded', ({ code }) => code);
    if (twice !== 'amount_changed') throw new Error('คืนเกินได้: ' + twice);
    await database.operations.delete(bill.seq);
    return request.opId;`);
  expect(await operations('refund.create')).toHaveLength(1);
  expect(
    await run(`const source = await sync.readRefundSlipSource(database, '${opId}');
      return [source.bill.documentNo, source.document.docNo];`),
  ).toEqual(['R01A-000001', 1]);
});

describe('บันทึกไม่แน่นอน', () => {
  const fill = async () => {
    await openShop(['0']);
    const bill = await sell(shopping);
    await button('บิล').click();
    await openRefund(bill);
    await button('ทั้งบิล').click();
    await button('ทำผิดรายการ').click();
    await button(FRESH).click();
    await button('คืนเงินสด 270.00').click();
    await typeOwnerPin(OWNER_PIN.slice(0, -1));
  };
  const lastDigit = () =>
    pinDialog()
      .getByRole('button', { name: OWNER_PIN.slice(-1), exact: true })
      .click();

  it('ล้มแล้วบอกว่ายังไม่ได้คืน สิ่งที่เลือกยังอยู่ ลองใหม่ได้เลขแรก', async () => {
    await fill();
    // การตรวจ PIN เขียนฐานข้อมูลก่อน จึงให้ล้มตอนออกเลข
    await page.evaluate(() => {
      const store = IDBObjectStore.prototype;
      const { add } = store;
      store.add = () => {
        store.add = add;
        throw new DOMException('', 'QuotaExceededError');
      };
      const { put } = store;
      store.put = function (...args: Parameters<typeof put>) {
        if ((args[0] as { type?: string }).type !== 'refund.create') return put.apply(this, args);
        store.put = put;
        throw new DOMException('', 'QuotaExceededError');
      };
    });
    await lastDigit();
    await page.getByText('ยังไม่ได้คืนเงิน อย่าเพิ่งจ่ายเงินให้ลูกค้า').waitFor();
    expect(await operations('refund.create')).toEqual([]);
    await pauseTaps();
    await button('คืนเงินสด 270.00').click();
    await typeOwnerPin();
    await payout().getByText('V01A-000001').waitFor();
    expect(await operations('refund.create')).toHaveLength(1);
  });

  it('ไม่รู้ผลและตรวจไม่ได้ ห้ามจ่ายเงิน ล็อกหน้าไว้ แล้วกดตรวจได้ใบเดียว', async () => {
    await fill();
    await page.evaluate(() => {
      const index = IDBIndex.prototype;
      const { get, getAll, openCursor } = index;
      const store = IDBObjectStore.prototype;
      const { add, put } = store;
      const lose = (original: typeof add) =>
        function (this: IDBObjectStore, ...args: Parameters<typeof add>) {
          if ((args[0] as { type?: string }).type === 'refund.create') {
            Object.assign(store, { add, put });
            const { transaction } = this;
            transaction.oncomplete = () => {
              Object.assign(globalThis, { hasLostReply: true });
              transaction.onabort?.(new Event('abort'));
            };
          }
          return original.apply(this, args);
        };
      Object.assign(store, { add: lose(add), put: lose(put) });
      const broken = <T extends (...args: never[]) => unknown>(original: T) =>
        function (this: IDBIndex, ...args: Parameters<T>) {
          if ('hasLostReply' in globalThis) throw new DOMException('', 'UnknownError');
          return Reflect.apply(original, this, args);
        };
      Object.assign(index, {
        get: broken(get),
        getAll: broken(getAll),
        openCursor: broken(openCursor),
      });
      Object.assign(globalThis, {
        repairReading: () => Object.assign(index, { get, getAll, openCursor }),
      });
    });
    await lastDigit();
    await page.getByText('ยังไม่แน่ใจว่าบันทึกการคืนเงินแล้วหรือยัง').waitFor();
    expect(await row('R01A-000001').isDisabled()).toBe(true);
    await page.evaluate(() =>
      (globalThis as unknown as { repairReading: () => void }).repairReading(),
    );
    await pauseTaps();
    await button('ตรวจอีกครั้ง').click();
    await payout().getByText('V01A-000001').waitFor();
    expect(await operations('refund.create')).toHaveLength(1);
  });
});

const OTHER_BILL = 'R02A-000593';
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const search = () => page.getByRole('textbox', { name: 'ค้นเลขบิล' });
/** เวลาของใบคืนนำหน้านาฬิกาเครื่องเท่ากับที่เซิร์ฟเวอร์นำหน้า */
async function expectLastRefundAhead(minutes: number) {
  const time = await run<string>(`
    return (await database.operations.toArray())
      .filter(({ type }) => type === 'refund.create').at(-1).occurredAt;`);
  expect(Math.abs(Date.parse(time) - Date.now() - minutes * 60_000)).toBeLessThan(60_000);
}

/** บิลตามที่เซิร์ฟเวอร์รู้ ไม่บอกอย่างอื่นคือขายจากจุดคิดเงิน 2 */
function serverBill(goods: Goods[], change: Partial<ServerBill> = {}): ServerBill {
  const { lines, ...bill } = calculateBill({
    vatRateBp: 700,
    lines: goods.map(({ satang, qtyMilli = 1000 }) => ({
      ...{ unitPriceSatang: satang, modifiersSatang: 0, qtyMilli },
      taxCategory: 'vat' as const,
    })),
  });
  const { totalSatang, calcVersion, billDiscountSatang, serviceChargeSatang } = bill;
  return {
    serverTime: minutesAgo(0),
    orderId: randomUUID(),
    documentNo: OTHER_BILL,
    order: {
      ...{ totalSatang, calcVersion, billDiscountSatang, serviceChargeSatang },
      soldAt: minutesAgo(90),
      queueNo: null,
      lines: lines.map((line, index) => ({
        ...line,
        productId: testId(6, index + 1),
        name: goods[index]?.name ?? '',
        sellBy: goods[index]?.weight ? 'weight' : 'piece',
        unitName: goods[index]?.weight ? 'กก.' : 'ชิ้น',
        trackStock: goods[index]?.track ?? true,
        modifiers: [],
      })),
      payments: [{ method: 'cash', amountSatang: totalSatang }],
    },
    sellerName: 'มะลิ',
    isTaxInvoice: false,
    soldBy: { deviceId: testId(1, 9), registerName: 'จุดคิดเงิน 2', lastSeenAt: minutesAgo(4) },
    refunds: [],
    ...change,
  };
}
const refundedElsewhere = (
  lineNo: number,
  netSatang: number,
  qtyMilli = 1000,
): ServerBill['refunds'][number] => ({
  id: randomUUID(),
  documentNo: 'V02A-000007',
  refundedAt: minutesAgo(5),
  method: 'cash',
  reason: 'wrong_item',
  totalSatang: netSatang,
  staffName: 'มะลิ',
  approverName: 'เจ้าของสมมติ',
  lines: [{ lineNo, qtyMilli, netSatang }],
});
/** บิลของเครื่องนี้ตามที่เซิร์ฟเวอร์รู้ */
async function sentBill(refunds: ServerBill['refunds']): Promise<ServerBill> {
  const [operation] = await operations('order.create');
  const order = operation?.payload as unknown as OrderCreate;
  const { deviceId = '' } = api.me.device ?? {};
  return {
    ...serverBill(shopping, { refunds, documentNo: 'R01A-000001' }),
    orderId: operation?.entityId ?? '',
    order,
    soldBy: { deviceId, registerName: 'จุดคิดเงิน 1', lastSeenAt: minutesAgo(0) },
  };
}
async function choose(...buttons: string[]) {
  for (const name of buttons) await button(name).click();
}
const doneWithRefund = async () => {
  await pauseTaps();
  await button('เสร็จแล้ว').click();
  await pauseTaps();
};

describe('บิลของเครื่องอื่น', () => {
  it('ค้นด้วยเลขเต็ม คืนบางส่วนแล้วคืนที่เหลือก่อนใบแรกส่งถึง เงินรวมเท่าบิล และสต๊อกกลับครั้งเดียว', async () => {
    await openShop(['1', '0', '00']);
    const bill = serverBill(shopping, { refunds: [refundedElsewhere(3, 5000)] });
    api.bills.set(OTHER_BILL, bill);
    await button('บิล').click();
    await search().fill('593');
    await page.getByText('ไม่พบบิล 593 ในเครื่องนี้').waitFor();
    expect(api.calls).not.toContain('GET /v1/orders');
    await search().fill(OTHER_BILL.toLowerCase());
    await row(OTHER_BILL).getByText('คืนบางส่วน').waitFor();
    await row(OTHER_BILL).click();
    await openPane().getByText('ขายโดย มะลิ ที่จุดคิดเงิน 2').waitFor();
    await openPane().getByText('V02A-000007').waitFor();
    expect(await button('ดูใบเสร็จ').count()).toBe(0);
    expect(await button('ดูใบคืนเงิน V02A-000007').count()).toBe(0);
    await pauseTaps();
    await button('คืนเงิน').click();
    await heading(`คืนเงิน ${OTHER_BILL}`).waitFor();
    expect(await openPane().innerText()).toMatch(/น้ำดื่ม\s+คืนครบแล้ว/);
    await pauseTaps();
    // งานของเครื่องนี้ยังไม่ถึงเซิร์ฟเวอร์ แต่ค้นบิลได้
    api.refusePush = () => ({ status: 503, json: { code: 'internal' } });
    await choose('เพิ่มจำนวน ลาเต้เย็น', 'ลูกค้าเปลี่ยนใจ', FRESH, 'คืนเงินสด 65.00');
    await typeOwnerPin();
    await payout().getByText('อ้างบิล R02A-000593').waitFor();
    await button('ดูใบคืนเงิน').click();
    const slip = page.getByRole('dialog', { name: 'ใบคืนเงิน' });
    await slip.getByText('1 ลาเต้เย็น 65.00').waitFor();
    await button('ปิด').click();
    await doneWithRefund();

    await openRefund(OTHER_BILL);
    expect(await openPane().innerText()).toMatch(/ลาเต้เย็น\s+คืนได้ 1/);
    await choose('ทั้งหมดที่เหลือ', 'ลูกค้าเปลี่ยนใจ', FRESH, 'คืนเงินสด 155.00');
    await typeOwnerPin();
    await payout().waitFor();
    await doneWithRefund();
    await row(OTHER_BILL).getByText('คืนแล้ว รอส่ง').waitFor();

    expect(await refunds()).toMatchObject([
      { orderId: bill.orderId, kind: 'refund', totalSatang: 6500, document: { docNo: 1 } },
      {
        orderId: bill.orderId,
        totalSatang: 15_500,
        lines: [
          { lineNo: 1, refundedQtyMilli: 1000, refundedSatang: 6500 },
          { lineNo: 2, refundedQtyMilli: 0 },
        ],
      },
    ]);
    // ลาเต้ไม่ตัดสต๊อก จึงมีแค่ครัวซองต์ที่กลับเข้า
    const [, second] = await operations('refund.create');
    expect(second?.refundedBill?.lines.map(({ trackStock }) => trackStock)).toEqual([
      false,
      true,
      true,
    ]);
    api.refusePush = () => null;
    expect(await run('return sync.syncNow();')).toBe(true);
    expect([...api.received.values()].filter(({ type }) => type === 'refund.create')).toHaveLength(
      2,
    );
  });

  it('ไม่มีเน็ตค้นไม่ได้และคืนไม่ได้ ต่อเน็ตแล้วทำต่อได้โดยไม่ต้องเลือกใหม่', async () => {
    await openShop(['0']);
    api.bills.set(OTHER_BILL, serverBill(shopping));
    await button('บิล').click();
    await setOnline(false);
    await search().fill(OTHER_BILL);
    await page.getByText('ต้องต่อเน็ตก่อน').waitFor();
    await setOnline(true);
    await button('ลองใหม่').click();
    await openRefund(OTHER_BILL);
    await choose('ทั้งบิล', 'ทำผิดรายการ', FRESH);
    await setOnline(false);
    await button('คืนเงินสด 270.00').click();
    await page.getByText('ต้องต่อเน็ตเพื่อดูยอดล่าสุดก่อนคืน').waitFor();
    expect(await pinDialog().count()).toBe(0);
    await setOnline(true);
    await button('คืนเงินสด 270.00').click();
    await typeOwnerPin();
    await payout().waitFor();
    expect(await refunds()).toMatchObject([{ kind: 'void', totalSatang: 27_000 }]);
  });

  it('บิลที่ไม่มีในร้านและบิลที่ออกใบกำกับภาษีคืนไม่ได้', async () => {
    await openShop(['0']);
    await button('บิล').click();
    await search().fill('R09Z-000001');
    await page.getByText('ไม่พบบิล R09Z-000001 ในร้านนี้').waitFor();

    api.bills.set(OTHER_BILL, serverBill(shopping, { isTaxInvoice: true }));
    await search().fill(OTHER_BILL);
    await row(OTHER_BILL).click();
    await page.getByText('บิลที่ออกเป็นใบกำกับภาษียังคืนเงินในระบบไม่ได้').waitFor();
    expect(await button('คืนเงิน').count()).toBe(0);
    expect(await refunds()).toEqual([]);
  });

  it('เครื่องที่นาฬิกาช้าคืนบิลของเครื่องอื่นได้ ใบคืนได้เวลาจริง', async () => {
    await openShop(['0']);
    await button('บิล').click();
    const bill = serverBill(shopping, { documentNo: 'R02A-000594' });
    bill.order.soldAt = minutesAgo(-70);
    api.bills.set(bill.documentNo, bill);
    api.clockAheadMs = 70 * 60_000;
    await search().fill(bill.documentNo);
    await openRefund(bill.documentNo);
    await choose('ทั้งบิล', 'ทำผิดรายการ', FRESH, 'คืนเงินสด 270.00');
    await typeOwnerPin();
    await payout().waitFor();
    await expectLastRefundAhead(70);
  });

  it('นาฬิกาเดินหน้าระหว่างรอ PIN เจ้าของ ยังไม่คืนจนกว่าจะยืนยันเวลา', async () => {
    await page.clock.install();
    await openShop(['0']);
    await sell(shopping);
    await button('บิล').click();
    await setOnline(false);
    await openRefund('R01A-000001');
    await choose('ทั้งบิล', 'ทำผิดรายการ', FRESH, 'คืนเงินสด 270.00');
    await pinDialog().getByText('PIN 6 หลัก').waitFor();
    await page.clock.setSystemTime(Date.now() + 5 * 3_600_000);
    await typeOwnerPin();
    await page.getByText('ยังไม่ได้คืนเงิน อย่าเพิ่งจ่ายเงินให้ลูกค้า นาฬิกาของเครื่องเพิ่งเปลี่ยน').waitFor();
    expect(await refunds()).toEqual([]);
    // เน็ตกลับมาแล้วแอปถามเซิร์ฟเวอร์และปิดหน้าถามเวลาเอง
    await setOnline(true);
    await heading('ตอนนี้วันและเวลานี้ใช่ไหม').waitFor({ state: 'hidden' });
    await heading('กำลังเช็กเวลา').waitFor({ state: 'hidden' });
    await button('คืนเงินสด 270.00').click();
    await typeOwnerPin();
    await payout().waitFor();
    await expectLastRefundAhead(0);
  });

  it('ขายตอนนาฬิกาเร็วแล้วนาฬิกากลับมาถูก คืนได้ทั้งตอนมีเน็ตและไม่มีเน็ต', async () => {
    await openShop(['0']);
    const bill = serverBill(shopping);
    bill.order.soldAt = minutesAgo(-180);
    api.bills.set(OTHER_BILL, bill);
    await button('บิล').click();
    await search().fill(OTHER_BILL);
    await openRefund(OTHER_BILL);
    await choose('ทั้งบิล', 'ทำผิดรายการ', FRESH, 'คืนเงินสด 270.00');
    await typeOwnerPin();
    await payout().waitFor();
    await button('เสร็จแล้ว').click();

    await sell(shopping, { minutesFast: 180 });
    await setOnline(false);
    await search().fill('');
    await openRefund('R01A-000001');
    await choose('ทั้งบิล', 'ทำผิดรายการ', FRESH, 'คืนเงินสด 270.00');
    await typeOwnerPin();
    await payout().waitFor();
    expect(await refunds()).toHaveLength(2);
  });

  it('ไม่มีเน็ตและนาฬิกาช้า คืนได้และใบคืนได้เวลาจริงจากการติดต่อครั้งล่าสุด', async () => {
    await openShop(['0']);
    await sell(shopping, { minutesFast: 70 });
    api.clockAheadMs = 70 * 60_000;
    expect(await run('return sync.syncNow();')).toBe(true);
    await setOnline(false);
    await button('บิล').click();
    await openRefund('R01A-000001');
    await choose('ทั้งบิล', 'ทำผิดรายการ', FRESH, 'คืนเงินสด 270.00');
    await typeOwnerPin();
    await payout().waitFor();
    await expectLastRefundAhead(70);
  });

  it('เครื่องที่ขายขาดการติดต่อเกิน 15 นาที เตือนก่อนใส่ PIN แต่ยังคืนได้', async () => {
    await openShop(['0']);
    const quiet = serverBill(shopping);
    quiet.soldBy.lastSeenAt = minutesAgo(16);
    api.bills.set(OTHER_BILL, quiet);
    api.bills.set('R02A-000594', serverBill(shopping, { documentNo: 'R02A-000594' }));
    await button('บิล').click();
    await search().fill('R02A-000594');
    await openRefund('R02A-000594');
    expect(await page.getByText('อาจคืนเงินบิลนี้ไปแล้วแต่ยังไม่ส่ง').count()).toBe(0);
    await search().fill(OTHER_BILL);
    await openRefund(OTHER_BILL);
    await page.getByText('จุดคิดเงิน 2 ที่ขายบิลนี้ไม่ได้ต่อเน็ตตั้งแต่').waitFor();
    await choose('ทั้งบิล', 'ทำผิดรายการ', FRESH, 'คืนเงินสด 270.00');
    await typeOwnerPin();
    await payout().waitFor();
  });
});

describe('บิลของเครื่องนี้ที่อีกเครื่องคืนไปแล้ว', () => {
  it('มีเน็ตบอกยอดที่เหลือก่อนใส่ PIN แล้วคืนที่เหลือได้พอดี', async () => {
    await openShop(['0']);
    const bill = await sell(shopping);
    api.bills.set(bill, await sentBill([refundedElsewhere(1, 6500)]));
    await button('บิล').click();
    await openRefund(bill);
    await choose('ทั้งบิล', 'ทำผิดรายการ', FRESH, 'คืนเงินสด 270.00');
    await page.getByText('บางรายการเพิ่งถูกคืนไปแล้ว').waitFor();
    expect(await pinDialog().count()).toBe(0);
    // หน้าจออ่านบิลในเครื่องใหม่หลังบอกข้อความ ยอดจึงตามมาทีหลังได้เล็กน้อย
    await expect.poll(() => openPane().innerText()).toMatch(/ลาเต้เย็น\s+คืนได้ 1/);
    await button('คืนเงินสด 205.00').click();
    await typeOwnerPin();
    await payout().waitFor();
    expect(await refunds()).toMatchObject([
      {
        kind: 'refund',
        totalSatang: 20_500,
        lines: [{ refundedQtyMilli: 1000, refundedSatang: 6500 }, {}, {}],
      },
    ]);
  });

  it('คืนชิ้นเดียวกันไปแล้วทั้งสองเครื่อง รายการอื่นยังคืนได้', async () => {
    await openShop(['0']);
    const bill = await sell(shopping);
    await button('บิล').click();
    await setOnline(false);
    await openRefund(bill);
    await choose('เพิ่มจำนวน ครัวซองต์', 'ทำผิดรายการ', FRESH, 'คืนเงินสด 90.00');
    await typeOwnerPin();
    await payout().waitFor();
    await doneWithRefund();
    await setOnline(true);
    api.bills.set(bill, await sentBill([refundedElsewhere(2, 9000)]));
    await openRefund(bill);
    await choose('ทั้งหมดที่เหลือ', 'ทำผิดรายการ', FRESH, 'คืนเงินสด 180.00');
    await typeOwnerPin();
    await payout().waitFor();
    expect((await refunds())[1]?.lines.map(({ lineNo }) => lineNo)).toEqual([1, 3]);
  });

  it('เซิร์ฟเวอร์ไม่ตอบใน 5 วินาที คืนจากข้อมูลในเครื่องได้', async () => {
    await openShop(['0']);
    const bill = await sell(shopping);
    const { promise, resolve } = Promise.withResolvers<void>();
    api.slowReply = { to: 'GET /v1/orders', until: promise };
    await button('บิล').click();
    await openRefund(bill);
    await choose('ทั้งบิล', 'ทำผิดรายการ', FRESH, 'คืนเงินสด 270.00');
    await button('กำลังดูยอดล่าสุด').waitFor();
    await typeOwnerPin();
    await payout().waitFor();
    resolve();
  });
});

describe.each([360, 1280])('บิลของเครื่องอื่น จอกว้าง %i px', (width) => {
  it.each(['normal', 'large'])('ไม่ล้นและใช้ได้ทุกคน (ตัวหนังสือ %s)', async (size) => {
    await openShop(['0']);
    const bill = serverBill(shopping, { refunds: [refundedElsewhere(3, 5000)] });
    bill.soldBy = { ...bill.soldBy, lastSeenAt: minutesAgo(200) };
    api.bills.set(OTHER_BILL, bill);
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate((value) => {
      document.documentElement.dataset.textSize = value;
    }, size);
    await button('บิล').click();
    await search().fill('593');
    await page.getByText('ไม่พบบิล 593 ในเครื่องนี้').waitFor();
    await expectAccessible(page);
    await shot(`search-${width}-${size}`);
    await search().fill(OTHER_BILL);
    await openRefund(OTHER_BILL);
    await expectAccessible(page);
    await shot(`other-refund-${width}-${size}`);
    await button('กลับ').click();
    await heading(OTHER_BILL).waitFor();
    await expectAccessible(page);
    await shot(`other-bill-${width}-${size}`);
  });
});

describe.each([360, 600, 960, 1280])('จอกว้าง %i px', (width) => {
  it.each(['normal', 'large'])('ไม่ล้นและใช้ได้ทุกคน (ตัวหนังสือ %s)', async (size) => {
    await openShop(['0']);
    const long = 'ผงซักฟอกสูตรเข้มข้นกลิ่นดอกไม้'.repeat(3);
    const bill = await sell([
      { name: long, satang: 104_500_000, qtyMilli: 12_000 },
      { name: 'กล้วยน้ำว้า', satang: 3500, weight: true, qtyMilli: 12_345 },
      { name: 'ลาเต้เย็น', satang: 6500, track: false },
    ]);
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate((value) => {
      document.documentElement.dataset.textSize = value;
    }, size);
    await button('บิล').click();
    await row(bill).waitFor();
    await expectAccessible(page);
    await shot(`list-${width}-${size}`);
    await openRefund(bill);
    await button(/^คืนเงินสด/).click();
    await page.getByText('เลือกเหตุผลก่อนคืนเงิน').waitFor();
    await button('ทั้งบิล').click();
    await button('ลูกค้าเปลี่ยนใจ').click();
    await expectAccessible(page);
    await shot(`refund-${width}-${size}`);
    await button(USED).click();
    await button(/^คืนเงินสด/).click();
    await typeOwnerPin();
    await payout().waitFor();
    await expectAccessible(page);
    await shot(`done-${width}-${size}`);
    await pauseTaps();
    await button('เสร็จแล้ว').click();
    await pauseTaps();
    await row(bill).click();
    await heading(bill).waitFor();
    await expectAccessible(page);
    await shot(`bill-${width}-${size}`);
  });
});
