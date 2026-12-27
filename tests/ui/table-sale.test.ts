import {
  calculateBill,
  type OrderCreate,
  orderCreateSchema,
  ticketCancelSchema,
  verifyBill,
} from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Cart, HeldBill } from '../../apps/web/src/sync/index.ts';
import type { describeTables } from '../../apps/web/src/table-test-data.ts';
import { FakeApi, pairingCode } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';

const CASHIER_ID = '00000000-0000-4000-8000-000000000012';
const CASHIER_PIN = '7316';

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
const board = () => page.getByRole('region', { name: 'โต๊ะ', exact: true });
/** การ์ดของโต๊ะ ข้อความบนการ์ดเริ่มด้วยชื่อ สถานะ แล้วยอด */
const card = (n: number, text = '') =>
  board().getByRole('button', { name: new RegExp(`^โต๊ะ ${n}\\s*${text}`) });
/** ปุ่มบอกยอดของรอบนี้ด้วย */
const sendButton = (n: number) => button(new RegExp(`^สั่งเข้าโต๊ะ ${n}\\s*\\d`));
const detail = (n: number) => page.getByRole('region', { name: `โต๊ะ ${n}`, exact: true });
const notice = (text: string) => page.getByText(text).filter({ visible: true }).first();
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
    const tables = await import('/src/table-test-data.ts');
    const database = await deviceStore.database();
    ${code}
  })()`);
}
const where = () =>
  run<Awaited<ReturnType<typeof describeTables>>>('return tables.describeTables(database);');
type Pending = { type: string; entityId: string; occurredAt: string; payload: unknown };
const pending = () => run<Pending[]>('return sync.readPending(database, 100);');
/** งานของโต๊ะที่รอส่ง ไม่รวมรอบที่สั่ง */
const cancels = async () =>
  (await pending())
    .filter(({ type }) => type === 'ticket.cancel')
    .map(({ payload }) => ticketCancelSchema.parse(payload));
const orders = async (): Promise<OrderCreate[]> =>
  (await pending())
    .filter(({ type }) => type === 'order.create')
    .map(({ payload }) => {
      const order = orderCreateSchema.parse(payload);
      expect(verifyBill(order)).toEqual([]);
      return order;
    });

async function enter() {
  await button(/^ฝน/).click();
  for (const digit of CASHIER_PIN) await button(digit).click();
}
async function openTables(scenario = 'vat', count = 6) {
  // งานที่ส่งแล้วต้องยังอ่านได้จากคิว ชุดนี้ตรวจสิ่งที่เครื่องบันทึก
  api.overrides.set('POST /v1/sync/push', FakeApi.refuse(500, 'internal', ''));
  await page.goto(web.origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await page.getByLabel('รหัสจับคู่ 8 หลัก', { exact: true }).fill(pairingCode);
  await button('จับคู่เครื่อง').click();
  await button(/^ฝน/).waitFor();
  await run('await skipOpenShift(database);');
  api.shopData = await run(`
    const { device } = await sync.readShop(database);
    const page = shopData('${scenario}', data.testId(1, 1), 0);
    const registers = page.registers.map((row) => ({ ...row, id: device.registerId }));
    const shop = { ...page, registers };
    return ${count > 0 ? `tables.withTables(shop, ${count})` : 'shop'};`);
  await run('await sync.syncNow();');
  await enter();
  if (count > 0) await board().waitFor();
}
const setOnline = async (online: boolean) => {
  api.online = online;
  await context.setOffline(!online);
};
/** แตะโต๊ะว่างแล้วใส่สินค้า */
async function pick(n: number, ...names: string[]) {
  await card(n, 'ว่าง').click();
  await page.getByText('กำลังสั่ง').waitFor();
  await pauseTaps();
  for (const name of names) await tile(name).click();
}
async function send(n: number) {
  await sendButton(n).click();
  await notice(`สั่งเข้าโต๊ะ ${n} แล้ว`).waitFor();
  await pauseTaps();
}
async function order(n: number, ...names: string[]) {
  await pick(n, ...names);
  await send(n);
}
async function orderMore(n: number, ...names: string[]) {
  await card(n).click();
  await detail(n)
    .getByRole('button', { name: /^สั่ง(เพิ่ม|ต่อ)$/ })
    .click();
  await page.getByText('กำลังสั่ง').waitFor();
  await pauseTaps();
  for (const name of names) await tile(name).click();
}
async function startPaying(n: number, total: string) {
  await card(n).click();
  await detail(n)
    .getByRole('button', { name: `คิดเงิน ${total}` })
    .click();
  await button(`รับเงิน ${total}`).waitFor();
  await pauseTaps();
}
async function payCash(total: string) {
  await button(`รับเงิน ${total}`).click();
  await pauseTaps();
  await button('พอดี').click();
  await button('ปิดบิล').click();
  await page.getByRole('region', { name: 'ปิดบิลแล้ว' }).waitFor();
}
const breakSaving = () =>
  page.evaluate(() => {
    const { put, add } = IDBObjectStore.prototype;
    const repairSaving = () => Object.assign(IDBObjectStore.prototype, { put, add });
    Object.assign(globalThis, { repairSaving });
    const fail = () => {
      throw new DOMException('', 'QuotaExceededError');
    };
    Object.assign(IDBObjectStore.prototype, { put: fail, add: fail });
  });
const repairSaving = () =>
  page.evaluate(() => void (globalThis as unknown as { repairSaving(): void }).repairSaving());

describe.each([true, false])('ขายที่โต๊ะ (มีเน็ต: %s)', (online) => {
  it('สั่งสามรอบแล้วคิดเงิน ได้บิลเดียวที่ยอดเท่ากับทุกรายการรวมกัน', async () => {
    await openTables();
    await where();
    await setOnline(online);
    await order(5, 'โซดา', 'ปลาเส้น');
    await card(5, 'มีลูกค้า\\s*22.00').waitFor();
    await orderMore(5, 'โซดา');
    await send(5);
    await orderMore(5, 'นมกล่องจืด', 'โซดา');
    await send(5);
    await card(5, 'มีลูกค้า\\s*59.50').waitFor();
    expect(await where()).toMatchObject({
      ...{ cart: [], at: null },
      sent: ['ticket.order', 'ticket.order', 'ticket.order'],
    });

    await startPaying(5, '59.50');
    await payCash('59.50');
    await page.getByText('โต๊ะ 5').first().waitFor();
    const [bill, ...others] = await orders();
    expect(others).toEqual([]);
    expect(bill).toMatchObject({
      channel: 'dine_in',
      queueNo: null,
      table: { name: '5' },
      totalSatang: 5950,
    });
    expect(bill?.lines.map(({ name, qtyMilli }) => [name, qtyMilli])).toEqual([
      ['โซดา', 3000],
      ['ปลาเส้น', 1000],
      ['นมกล่องจืด', 1000],
    ]);
    const piece = (unitPriceSatang: number, qtyMilli: number) =>
      ({ unitPriceSatang, qtyMilli, modifiersSatang: 0, taxCategory: 'vat' }) as const;
    const lines = [piece(1200, 3000), piece(1000, 1000), piece(1350, 1000)];
    expect(bill?.totalSatang).toBe(calculateBill({ lines, vatRateBp: 700 }).totalSatang);

    await button('กลับไปหน้าโต๊ะ').click();
    await card(5, 'ว่าง').waitFor();
    expect(await where()).toMatchObject({ tickets: [], at: null });
  });

  it('ออกจากโต๊ะโดยไม่สั่ง รายการอยู่กับโต๊ะนั้น แม้ปิดแอป', async () => {
    await openTables();
    await where();
    await setOnline(online);
    await pick(1, 'โซดา');
    await button('หน้าโต๊ะ').click();
    await card(1, 'ยังไม่สั่ง').waitFor();
    await pauseTaps();
    await order(2, 'ปลาเส้น');
    expect((await where()).tickets).toEqual([
      { table: '1', draft: ['โซดา 1'], items: [] },
      { table: '2', draft: [], items: ['ปลาเส้น 1'] },
    ]);
    await setOnline(true);
    await page.reload();
    await enter();
    await card(1, 'ยังไม่สั่ง').click();
    // ยังไม่ได้สั่งจึงคิดเงินไม่ได้
    expect(
      await detail(1)
        .getByRole('button', { name: /^คิดเงิน/ })
        .count(),
    ).toBe(0);
    await orderMore(1, 'ปลาเส้น');
    await send(1);
    await card(1, 'มีลูกค้า\\s*22.00').waitFor();
    await card(2, 'มีลูกค้า\\s*10.00').waitFor();
  });
});

it('ปิดแอปขณะกำลังสั่ง เปิดใหม่แล้วอยู่ที่โต๊ะเดิม', async () => {
  await openTables();
  await pick(3, 'โซดา');
  await expect.poll(async () => (await where()).cart).toEqual(['โซดา 1']);
  await page.reload();
  await enter();
  await page.getByText('กำลังสั่ง').waitFor();
  await send(3);
  await card(3, 'มีลูกค้า\\s*12.00').waitFor();
});

it('แตะโต๊ะว่างแล้วออกโดยไม่ใส่อะไร โต๊ะยังว่าง', async () => {
  await openTables();
  await pick(4);
  await button('หน้าโต๊ะ').click();
  await card(4, 'ว่าง').waitFor();
  expect(await where()).toMatchObject({ tickets: [], at: null });
});

it('บิลหน้าร้านที่ทำค้างถูกพักเมื่อเปิดโต๊ะ และเรียกกลับได้ครบ', async () => {
  await openTables('cafe');
  await button('ขายหน้าร้าน').click();
  await pauseTaps();
  await tile('ลาเต้เย็น').click();
  await button(/^ใหญ่/).click();
  await button(/^ใส่บิล/).click();
  await pauseTaps();
  await button(/^ลดราคา ลาเต้เย็น/).click();
  await button('5 %').click();
  await button(/^ลด .* เหลือ/).click();
  await pauseTaps();
  await button('รับเงิน 71.25').waitFor();
  const cart = () => run<Cart>('return sync.readCart(database);');
  await expect.poll(async () => (await cart()).lines[0]?.discount).toBeTruthy();
  const before = await cart();

  await button('หน้าโต๊ะ').click();
  await board().waitFor();
  await pauseTaps();
  await order(1, 'คุกกี้');
  const [held] = await run<HeldBill[]>('return sync.readHeldBills(database);');
  expect(held).toMatchObject(before);
  await button('ขายหน้าร้าน').click();
  await button('พักไว้ 1 บิล เปิดดู').click();
  await dialogs()
    .getByRole('button', { name: /^ขายบิลนี้ต่อ/ })
    .click();
  await button('รับเงิน 71.25').waitFor();
  expect(await cart()).toEqual(before);
});

describe('ยกเลิก', () => {
  it('ยกเลิกบางจำนวนต้องเลือกเหตุผล แล้วได้ประวัติหนึ่งงานที่ตรงกับจอ', async () => {
    await openTables();
    await order(5, 'โซดา', 'โซดา', 'โซดา', 'ปลาเส้น');
    await card(5).click();
    await button('ยกเลิก โซดา รอบที่ 1').click();
    const confirm = button('ยืนยันยกเลิกรายการ');
    expect(await confirm.isDisabled()).toBe(true);
    await dialogs().getByRole('button', { name: /^เพิ่ม/ }).click();
    await dialogs().getByText('24.00').waitFor();
    await dialogs().getByText('ของหมด').click();
    await confirm.dblclick();
    await notice('ยกเลิกรายการแล้ว').waitFor();
    await card(5, 'มีลูกค้า\\s*22.00').waitFor();
    expect(await cancels()).toEqual([
      {
        ...{ tableName: '5', cancelledBy: CASHIER_ID, reason: 'out_of_stock' },
        ...{ totalSatang: 2400, isWholeTicket: false },
        items: [expect.objectContaining({ name: 'โซดา', unitName: 'ชิ้น', qtyMilli: 2000 })],
      },
    ]);
  });

  it('ยกเลิกทั้งโต๊ะแล้วโต๊ะว่าง และประวัติบอกยอด', async () => {
    await openTables();
    await order(5, 'โซดา', 'ปลาเส้น');
    await card(5).click();
    await button('ยกเลิกทั้งโต๊ะ').click();
    await dialogs().getByText('ลูกค้าเปลี่ยนใจ').click();
    await button('ยืนยันยกเลิกทั้งโต๊ะ').dblclick();
    await card(5, 'ว่าง').waitFor();
    expect(await cancels()).toMatchObject([
      {
        ...{ tableName: '5', cancelledBy: CASHIER_ID, reason: 'changed_mind' },
        ...{ totalSatang: 2200, isWholeTicket: true },
        items: [
          { name: 'โซดา', qtyMilli: 1000 },
          { name: 'ปลาเส้น', qtyMilli: 1000 },
        ],
      },
    ]);
  });

  it('บันทึกไม่สำเร็จ รายการยังอยู่และไม่มีประวัติ ลองใหม่ได้ครั้งเดียว', async () => {
    await openTables();
    await order(5, 'โซดา', 'ปลาเส้น');
    await card(5).click();
    await button('ยกเลิก โซดา รอบที่ 1').click();
    await dialogs().getByText('สั่งผิด').click();
    await breakSaving();
    await button('ยืนยันยกเลิกรายการ').click();
    const retry = button('ลองใหม่');
    await retry.waitFor();
    await repairSaving();
    expect((await where()).tickets).toEqual([
      { table: '5', draft: [], items: ['โซดา 1', 'ปลาเส้น 1'] },
    ]);
    expect(await cancels()).toEqual([]);
    await retry.click();
    await card(5, 'มีลูกค้า\\s*10.00').waitFor();
    expect(await cancels()).toHaveLength(1);
  });
});

it('แตะสั่งและคิดเงินรัว ๆ ได้ผลครั้งเดียว', async () => {
  await openTables();
  await pick(5, 'โซดา');
  await sendButton(5).click({ clickCount: 4 });
  await card(5, 'มีลูกค้า\\s*12.00').waitFor();
  expect((await where()).tickets).toEqual([{ table: '5', draft: [], items: ['โซดา 1'] }]);
  await pauseTaps();
  await card(5).click();
  await button('คิดเงิน 12.00').click({ clickCount: 4 });
  await button('รับเงิน 12.00').waitFor();
  expect(await where()).toMatchObject({ cart: ['โซดา 1'], at: '5 pay' });
  await pauseTaps();
  await payCash('12.00');
  expect(await orders()).toHaveLength(1);
});

it('สั่งไม่สำเร็จ รายการยังอยู่บนจอ ลองใหม่แล้วได้รอบเดียว', async () => {
  await openTables();
  await pick(5, 'โซดา');
  await expect.poll(async () => (await where()).cart).toEqual(['โซดา 1']);
  await breakSaving();
  await sendButton(5).click();
  await button('ลองใหม่').waitFor();
  await repairSaving();
  await button('ลองใหม่').click();
  await card(5, 'มีลูกค้า\\s*12.00').waitFor();
  expect((await where()).tickets).toEqual([{ table: '5', draft: [], items: ['โซดา 1'] }]);
});

it('สั่งเพิ่มหรือยกเลิกหลังใส่ส่วนลด ส่วนลดหายและจอบอกให้ใส่ใหม่', async () => {
  await openTables();
  await order(5, 'โซดา', 'ปลาเส้น');
  const discount = async (total: string, after: string) => {
    await startPaying(5, total);
    await button(/^ส่วนลด/).click();
    await button('5 %').click();
    await button(/^ลด .* เหลือ/).click();
    await pauseTaps();
    await button(`รับเงิน ${after}`).waitFor();
    await button('หน้าโต๊ะ').click();
    await card(5, 'กำลังคิดเงิน').waitFor();
    await pauseTaps();
  };
  await discount('22.00', '20.90');
  // กลับมาคิดเงินโดยไม่แก้อะไร ส่วนลดยังอยู่
  await card(5).click();
  await button(/^คิดเงิน/).click();
  await button('รับเงิน 20.90').waitFor();
  await button('หน้าโต๊ะ').click();
  await pauseTaps();
  await orderMore(5, 'โซดา');
  await sendButton(5).click();
  await notice('ส่วนลดที่ใส่ไว้ถูกล้าง').waitFor();
  await pauseTaps();
  await discount('34.00', '32.30');
  await card(5).click();
  await button('ยกเลิก โซดา รอบที่ 2').click();
  await dialogs().getByText('สั่งผิด').click();
  await button('ยืนยันยกเลิกรายการ').click();
  await notice('ส่วนลดที่ใส่ไว้ถูกล้าง').waitFor();
  await pauseTaps();
  await startPaying(5, '22.00');
  await payCash('22.00');
  expect(await orders()).toMatchObject([{ totalSatang: 2200 }]);
});

it('บิลของโต๊ะที่กำลังคิดเงินแก้รายการไม่ได้ และรับเงินบางส่วนแล้วออกไม่ได้', async () => {
  await openTables();
  await order(5, 'โซดา');
  await startPaying(5, '12.00');
  expect(await button('เพิ่ม โซดา').count()).toBe(0);
  expect(await button('พักบิล').count()).toBe(0);
  await page.keyboard.type('8850000000013');
  await page.keyboard.press('Enter');
  await notice('กำลังคิดเงิน สแกนเพิ่มไม่ได้').waitFor();
  await button('รับเงิน 12.00').click();
  await pauseTaps();
  await button('5').click();
  await button('รับ 5.00').click();
  await page.getByRole('list', { name: 'ยอดที่รับแล้ว' }).getByRole('listitem').waitFor();
  expect(await button('หน้าโต๊ะ').count()).toBe(0);
  await page.reload();
  await enter();
  await button('พอดี').click();
  await button('ปิดบิล').click();
  await page.getByRole('region', { name: 'ปิดบิลแล้ว' }).waitFor();
  expect((await orders())[0]?.payments).toHaveLength(2);
});

it('ปิดกะไม่ได้ถ้ามีโต๊ะเปิด จอบอกว่าเหลือกี่โต๊ะ', async () => {
  await openTables();
  await order(1, 'โซดา');
  await order(2, 'โซดา');
  await page.getByRole('navigation').getByRole('button', { name: 'กะ', exact: true }).click();
  await page.getByText('มีโต๊ะที่ยังไม่คิดเงิน 2 โต๊ะ').waitFor();
});

it('ใบเสร็จและหน้าบิลแสดงชื่อโต๊ะ ณ เวลาขาย แม้เจ้าของแก้ชื่อทีหลัง', async () => {
  await openTables();
  await order(5, 'โซดา');
  await startPaying(5, '12.00');
  await payCash('12.00');
  await button('ดูใบเสร็จ').click();
  const receipt = page.getByRole('dialog', { name: 'ใบเสร็จ' });
  await receipt.getByText('โต๊ะ 5').waitFor();
  await receipt.getByRole('button', { name: 'ปิด', exact: true }).click();
  const { shopData } = api;
  if (!shopData) throw new Error('ยังไม่มีข้อมูลร้าน');
  const to = shopData.to + 1;
  api.shopData = {
    ...shopData,
    to,
    diningTables: shopData.diningTables.map((table) => ({ ...table, rev: to, name: 'ริมน้ำ' })),
  };
  await run('await sync.syncNow();');
  await page.getByRole('navigation').getByRole('button', { name: 'บิล', exact: true }).click();
  await page.getByText('R01A-000001').first().click();
  await page.getByText('โต๊ะ 5').first().waitFor();
  expect(await page.getByText('ริมน้ำ').count()).toBe(0);
});

it('เจ้าของเลิกใช้โต๊ะที่มีลูกค้าอยู่ ยังเห็นและคิดเงินได้ในชื่อเดิม', async () => {
  await openTables();
  await order(5, 'โซดา');
  const { shopData } = api;
  if (!shopData) throw new Error('ยังไม่มีข้อมูลร้าน');
  const to = shopData.to + 1;
  api.shopData = {
    ...shopData,
    to,
    shops: shopData.shops.map((shop) => ({ ...shop, rev: to, modules: { tables: false } })),
    diningTables: shopData.diningTables.map((table) => ({
      ...table,
      rev: to,
      archivedAt: '2026-12-26T00:00:00.000Z',
    })),
  };
  await run('await sync.syncNow();');
  await expect.poll(() => board().getByRole('listitem').count()).toBe(1);
  await board().getByRole('heading', { name: 'โต๊ะที่ยังไม่คิดเงิน' }).waitFor();
  await startPaying(5, '12.00');
  await payCash('12.00');
  expect(await orders()).toMatchObject([{ table: { name: '5' } }]);
});

it('ไม่ต่อเน็ตครบ 2 วัน โต๊ะเดิมสั่งเพิ่มและคิดเงินได้ แต่เปิดโต๊ะใหม่ไม่ได้', async () => {
  await openTables();
  await order(5, 'โซดา');
  api.overrides.set('GET /v1/sync/pull', FakeApi.refuse(500, 'internal', ''));
  await page.clock.install();
  // เปิดแอปทุกวันแต่ต่อระบบไม่ได้ เวลาที่ผ่านไปจึงไม่น่าสงสัยและแอปไม่ถามเวลา
  for (const hours of [20, 40, 49]) {
    await page.goto('about:blank');
    await page.clock.setSystemTime(Date.now() + hours * 3_600_000);
    await page.goto(web.origin);
    await button(/^ฝน/).waitFor();
    await run('await sync.syncNow();');
  }
  await enter();
  await page.getByText('ยังเปิดโต๊ะใหม่ไม่ได้').waitFor();
  expect(await card(1, 'ว่าง').getAttribute('aria-disabled')).toBe('true');
  await card(5).click();
  await detail(5).getByRole('button', { name: 'สั่งเพิ่ม' }).click();
  await page.clock.runFor(1000);
  await tile('ปลาเส้น').click();
  await sendButton(5).click();
  await card(5, 'มีลูกค้า\\s*22.00').waitFor();
});

it('อีกแท็บขายแทนแล้ว เห็นโต๊ะครบ และแท็บเดิมหยุด', async () => {
  await openTables();
  await order(5, 'โซดา');
  const second = await context.newPage();
  second.on('pageerror', (error) => pageErrors.push(error));
  await second.goto(web.origin);
  await second.getByRole('button', { name: /^ฝน/ }).click();
  for (const digit of CASHIER_PIN) {
    await second.getByRole('button', { name: digit, exact: true }).click();
  }
  await second.getByRole('button', { name: 'ใช้แท็บนี้แทน' }).click();
  await second.getByRole('button', { name: /^โต๊ะ 5\s*มีลูกค้า\s*12.00/ }).waitFor();
  await page.getByRole('heading', { name: 'แอปเปิดอยู่ในอีกแท็บ' }).waitFor();
});

it('ร้านที่ไม่ใช้โต๊ะไม่เห็นอะไรใหม่ในหน้าขาย', async () => {
  await openTables('vat', 0);
  await tile('โซดา').waitFor();
  expect(await page.getByRole('main').getByText('โต๊ะ').count()).toBe(0);
});

it('ทุกหน้าของโต๊ะไม่ล้นจอและเข้าถึงได้ ทั้งตัวหนังสือปกติและใหญ่', async () => {
  await openTables('cafe', 12);
  /** จอ 360, 600, 960 และ 1280 px */
  const everySize = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    for (const width of [360, 600, 960, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      for (const size of ['large', '']) {
        await page.evaluate((value) => {
          if (value) document.documentElement.dataset.textSize = value;
          else delete document.documentElement.dataset.textSize;
        }, size);
        await expectAccessible(page);
        const file = `test-results/ui/table-sale-${name}-${width}${size && '-large'}.png`;
        await page.screenshot({ path: file });
      }
    }
  };
  await order(5, 'คุกกี้', 'คุกกี้');
  await orderMore(5);
  await tile('ลาเต้เย็น').click();
  await button(/^ใหญ่/).click();
  await button(/^ใส่บิล/).click();
  await pauseTaps();
  // โต๊ะเป็นการกินที่ร้านเสมอ
  expect(await page.getByText('กลับบ้าน').count()).toBe(0);
  await everySize('order');
  await send(5);
  await pick(1, 'คุกกี้');
  await button('หน้าโต๊ะ').click();
  await board().waitFor();
  await pauseTaps();
  await button(/^โต๊ะ 1\s*ยังไม่สั่ง/).waitFor();
  await everySize('board');
  await card(5).click();
  await everySize('detail');
  await button('ยกเลิก คุกกี้ รอบที่ 1').click();
  await everySize('cancel');
  await page.keyboard.press('Escape');
  await button(/^คิดเงิน/).click();
  await button(/^รับเงิน/).waitFor();
  await everySize('pay');
  await pauseTaps();
  await payCash('125.00');
  await everySize('closed');
}, 120_000);
