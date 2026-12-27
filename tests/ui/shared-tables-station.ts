import { type OrderCreate, orderCreateSchema, verifyBill } from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest';
import type { describeTables } from '../../apps/web/src/table-test-data.ts';
import { FakeApi, pairingCode } from './fake-api.ts';
import { FakeTickets } from './fake-tickets.ts';
import { expectAccessible, startWeb } from './web.ts';

const PIN = '7316';
/** เกณฑ์ของ R3 */
export const SEEN_WITHIN_MS = 5000;

let web: Awaited<ReturnType<typeof startWeb>>;
/** เซิร์ฟเวอร์ของร้าน เริ่มใหม่ทุกข้อ */
export let tickets: FakeTickets;
let open: Station[] = [];

// ทุกไฟล์ที่ import ไฟล์นี้ได้การเปิดและปิดเว็บกับเครื่องขายชุดเดียวกัน
beforeAll(async () => {
  web = await startWeb();
});
afterAll(() => web?.close());
beforeEach(() => {
  tickets = new FakeTickets();
  open = [];
});
afterEach(async () => {
  for (const { context, errors } of open) {
    await context.close();
    expect(errors).toEqual([]);
  }
});

const staffId = (n: number) => `00000000-0000-4000-8000-00000000002${n}`;

export type StationOptions = {
  width?: number;
  registerCount?: number;
  tableCount?: number;
  /** จุดที่รับออเดอร์อย่างเดียว */
  orderOnly?: number;
  /** เปิดกะผ่านหน้าจอ ใช้กับข้อที่ปิดกะ ข้ออื่นข้ามขั้นนี้ */
  hasRealShift?: boolean;
  /** ค่าบริการของร้าน หน่วย 1/10000 */
  serviceChargeBp?: number;
  /** สินค้าที่ราคา 0 บาท */
  freeProduct?: string;
  /** `cafe` มีเมนูที่มีตัวเลือก */
  scenario?: 'vat' | 'cafe';
};

/** เครื่องขายหนึ่งเครื่องของร้านเดียวกัน แต่ละเครื่องมีเบราว์เซอร์ เน็ต และฐานข้อมูลของตัวเอง */
export class Station {
  readonly errors: Error[] = [];
  readonly api: FakeApi;
  readonly context: BrowserContext;
  readonly page: Page;
  private readonly staff: string;

  private constructor(n: number, staff: string, context: BrowserContext, page: Page) {
    this.staff = staff;
    this.context = context;
    this.page = page;
    page.on('pageerror', (error) => this.errors.push(error));
    this.api = new FakeApi();
    this.api.tickets = tickets;
    const [register] = this.api.registers;
    if (!register) throw new Error('ไม่มีจุดคิดเงิน');
    this.api.registers = [{ ...register, code: `0${n}`, name: `จุด ${n}` }];
    this.api.staff.push({ id: staffId(n), name: staff, role: 'cashier', pin: PIN });
    // รหัสเครื่องของ FakeApi เริ่มที่เลขเดียวกันทุกตัว
    for (let skipped = 0; skipped < n * 10; skipped += 1) this.api.enrollDevice();
    this.api.registers = [{ ...register, code: `0${n}`, name: `จุด ${n}` }];
    this.api.me = { device: null, owner: null };
  }

  static async start(n: number, staff: string, options: StationOptions = {}): Promise<Station> {
    const { width = 1280, registerCount = 2, tableCount = 6, orderOnly = 0 } = options;
    const { hasRealShift = false, serviceChargeBp = 0, freeProduct = '' } = options;
    const { scenario = 'vat' } = options;
    const context = await web.browser.newContext({
      viewport: { width, height: 800 },
      reducedMotion: 'reduce',
    });
    context.setDefaultTimeout(10_000);
    const station = new Station(n, staff, context, await context.newPage());
    open.push(station);
    const { api, page } = station;
    await api.attach(context);
    await page.goto(web.origin);
    await station.button('จับคู่เครื่องนี้กับร้าน').click();
    await page.getByLabel('รหัสจับคู่ 8 หลัก', { exact: true }).fill(pairingCode);
    await station.button('จับคู่เครื่อง').click();
    await station.button(new RegExp(`^${staff}`)).waitFor();
    if (n !== orderOnly && !hasRealShift) await station.run('await skipOpenShift(database);');
    api.shopData = await station.run(`
      const shop = tables.withTables(shopData('${scenario}', data.testId(1, 1), 0), ${tableCount}, ${serviceChargeBp});
      const { registerId, branchId } = await sync.readShop(database).then(({ device }) => device);
      const names = ['จุด 1', 'จุด 2'].slice(0, ${registerCount});
      const [own] = shop.registers;
      const [person] = shop.staff;
      const others = names.filter((name) => name !== 'จุด ${n}');
      return {
        ...shop,
        products: shop.products.map((row) =>
          row.name === '${freeProduct}' ? { ...row, priceSatang: 0 } : row),
        staff: [
          { ...person, id: '${staffId(1)}', name: 'ฝน' },
          { ...person, id: '${staffId(2)}', name: 'บอย' },
        ],
        registers: [
          { ...own, id: registerId, branchId, name: 'จุด ${n}' },
          ...others.map((name, index) => ({ ...own, id: data.testId(40, index), branchId, name })),
        ].map((row) => ({ ...row, takesPayment: row.name !== 'จุด ${orderOnly}' })),
      };`);
    await station.run('await sync.syncNow();');
    await station.enter();
    if (hasRealShift) await station.openShift();
    await station.board().waitFor();
    return station;
  }

  /** ใช้ข้อความ เพราะ Vitest แปลงคำสั่ง import ในฟังก์ชันให้เบราว์เซอร์อ่านไม่ได้ */
  run<T>(code: string): Promise<T> {
    return this.page.evaluate(`(async () => {
      const { deviceStore } = await import('/src/account/device-store.ts');
      const sync = await import('/src/sync/index.ts');
      const data = await import('/src/storage-test-data.ts');
      const { shopData, skipOpenShift } = await import('/src/sale-test-data.ts');
      const tables = await import('/src/table-test-data.ts');
      const database = await deviceStore.database();
      ${code}
    })()`);
  }

  button = (name: string | RegExp) =>
    this.page.getByRole('button', { name, exact: typeof name === 'string' });
  board = () => this.page.getByRole('region', { name: 'โต๊ะ', exact: true });
  card = (n: number, text = '') =>
    this.board().getByRole('button', { name: new RegExp(`^โต๊ะ ${n}\\s*${text}`) });
  detail = (n: number) => this.page.getByRole('region', { name: `โต๊ะ ${n}`, exact: true });
  text = (text: string | RegExp) => this.page.getByText(text).filter({ visible: true }).first();
  dialog = (name: string) => this.page.getByRole('dialog', { name });
  /** ชุดทดสอบแตะเร็วกว่าคน การแตะที่เดิมทันทีหลังจอเปลี่ยนจึงถูกนับเป็นการแตะซ้ำ */
  pauseTaps = () => this.page.waitForTimeout(500);
  where = () =>
    this.run<Awaited<ReturnType<typeof describeTables>>>('return tables.describeTables(database);');
  pending = () => this.run<{ type: string }[]>('return sync.readPending(database, 100);');

  async enter() {
    await this.button(new RegExp(`^${this.staff}`)).click();
    for (const digit of PIN) await this.button(digit).click();
  }
  /** เจ้าของเปลี่ยนจากเครื่องอื่น แล้วเครื่องนี้รับข้อมูลร้าน */
  async setTakesPayment(n: number, takesPayment: boolean) {
    const { shopData } = this.api;
    if (!shopData) throw new Error('ยังไม่มีข้อมูลร้าน');
    const rev = shopData.to + 1;
    const registers = shopData.registers.map((row) =>
      row.name === `จุด ${n}` ? { ...row, rev, takesPayment } : row,
    );
    this.api.shopData = { ...shopData, to: rev, registers };
    await this.run('await sync.syncNow();');
  }
  /** เจ้าของเปลี่ยนค่าบริการจากเครื่องอื่น แล้วเครื่องนี้รับข้อมูลร้าน */
  async setServiceCharge(serviceChargeBp: number) {
    const { shopData } = this.api;
    if (!shopData) throw new Error('ยังไม่มีข้อมูลร้าน');
    const rev = shopData.to + 1;
    const shops = shopData.shops.map((row) => ({
      ...row,
      rev,
      modules: { ...row.modules, service_charge_bp: serviceChargeBp },
    }));
    this.api.shopData = { ...shopData, to: rev, shops };
    await this.run('await sync.syncNow();');
  }
  tabs = () => this.page.getByRole('navigation').getByRole('button').allInnerTexts();
  goTo = (tab: string) =>
    this.page.getByRole('navigation').getByRole('button', { name: tab, exact: true }).click();
  async openShift() {
    await this.page.getByRole('heading', { name: 'เปิดกะ' }).waitFor();
    await this.pauseTaps();
    for (const digit of ['1', '0', '00']) await this.button(digit).click();
    await this.button('เปิดกะและเริ่มขาย').click();
  }
  /** นับเงินให้ครบพอดีแล้วปิดกะ */
  async closeShift(cash: Record<string, number>) {
    for (const [name, pieces] of Object.entries(cash)) {
      const field = this.page.getByLabel(`จำนวน ${name} บาท`, { exact: true });
      await field.fill(String(pieces));
    }
    await this.button('ยืนยันยอดที่นับ').click();
    await this.pauseTaps();
    await this.page.getByRole('main').getByRole('button', { name: 'ปิดกะ' }).click();
    await this.page.getByRole('heading', { name: 'ปิดกะแล้ว' }).waitFor();
  }
  async setOnline(online: boolean) {
    this.api.online = online;
    await this.context.setOffline(!online);
  }
  /** แตะโต๊ะแล้วใส่สินค้า แต่ยังไม่กดสั่ง */
  async pick(n: number, ...names: string[]) {
    await this.card(n).click();
    const more = this.detail(n).getByRole('button', { name: /^สั่ง(เพิ่ม|ต่อ)$/ });
    await this.text('กำลังสั่ง').or(more).first().waitFor();
    if (await more.isVisible()) await more.click();
    await this.text('กำลังสั่ง').waitFor();
    await this.pauseTaps();
    const products = this.page.getByRole('region', { name: 'สินค้า' });
    for (const name of names) await products.getByRole('button', { name }).click();
  }
  async send(n: number) {
    await this.button(new RegExp(`^สั่งเข้าโต๊ะ ${n}\\s*\\d`)).click();
    await this.text(`สั่งเข้าโต๊ะ ${n} แล้ว`).waitFor();
    await this.pauseTaps();
  }
  async order(n: number, ...names: string[]) {
    await this.pick(n, ...names);
    await this.send(n);
  }
  picker = (n: number) => this.page.getByRole('region', { name: `ย้ายโต๊ะ ${n} ไปไหน` });
  destination = (from: number, to: number, text = '') =>
    this.picker(from).getByRole('button', { name: new RegExp(`^โต๊ะ ${to}\\s*${text}`) });
  async startMoving(from: number, to: number) {
    if ((await this.detail(from).count()) === 0) await this.card(from).click();
    await this.pauseTaps();
    await this.detail(from).getByRole('button', { name: 'ย้ายโต๊ะ' }).click();
    await this.pauseTaps();
    await this.destination(from, to).click();
    await this.pauseTaps();
  }
  async move(from: number, to: number) {
    await this.startMoving(from, to);
    await this.button(`ย้ายไปโต๊ะ ${to}`).click();
    await this.text(`ย้ายโต๊ะ ${from} ไปโต๊ะ ${to} แล้ว`).waitFor();
    await this.pauseTaps();
  }
  async merge(from: number, to: number) {
    await this.startMoving(from, to);
    await this.button(`รวมเข้าโต๊ะ ${to}`).click();
    await this.text(`รวมโต๊ะ ${from} เข้าโต๊ะ ${to} แล้ว`).waitFor();
    await this.pauseTaps();
  }
  splitting = (n: number) => this.page.getByRole('region', { name: `แยกบิล โต๊ะ ${n}` });
  async startSplit(n: number) {
    if ((await this.detail(n).count()) === 0) await this.card(n).click();
    await this.pauseTaps();
    await this.detail(n).getByRole('button', { name: 'แยกบิล' }).click();
    await this.splitting(n).waitFor();
    await this.pauseTaps();
  }
  /** ชิ้นเดียวแตะเลือก หลายชิ้นแตะเพิ่มทีละชิ้น */
  async choose(n: number, ...names: string[]) {
    for (const name of names) {
      const text = name.replace(/[()]/g, '\\$&');
      await this.splitting(n)
        .getByRole('button', { name: new RegExp(`^(เลือก|เพิ่มจำนวน) ${text}$`) })
        .click();
    }
  }
  async paySplit(total: string) {
    await this.button(`คิดเงินบิลนี้ ${total}`).dblclick();
    await this.button(`รับเงิน ${total}`).waitFor();
    await this.pauseTaps();
    await this.payCash(total);
    await this.pauseTaps();
  }
  async splitNext() {
    await this.button('แยกบิลคนต่อไป').click();
    await this.pauseTaps();
  }
  async askToPay(n: number, total: string) {
    await this.card(n).click();
    await this.detail(n)
      .getByRole('button', { name: `คิดเงิน ${total}` })
      .click();
  }
  async startPaying(n: number, total: string) {
    await this.askToPay(n, total);
    await this.button(`รับเงิน ${total}`).waitFor();
    await this.pauseTaps();
  }
  async payCash(total: string) {
    await this.button(`รับเงิน ${total}`).click();
    await this.pauseTaps();
    await this.button('พอดี').click();
    await this.button('ปิดบิล').dblclick();
    await this.page.getByRole('region', { name: 'ปิดบิลแล้ว' }).waitFor();
  }
  /** ทุกบิลที่ปิดในเครื่องนี้ ส่งแล้วหรือยังก็ตาม */
  async orders(): Promise<OrderCreate[]> {
    const rows = await this.run<{ type: string; payload: unknown }[]>(
      'return database.operations.toArray();',
    );
    return rows
      .filter(({ type }) => type === 'order.create')
      .map(({ payload }) => {
        const order = orderCreateSchema.parse(payload);
        expect(verifyBill(order)).toEqual([]);
        return order;
      });
  }
}

export const startTwo = (options?: StationOptions) =>
  Promise.all([Station.start(1, 'ฝน', options), Station.start(2, 'บอย', options)]);

/** ปกติจอ 360, 600 และ 1280 px ทั้งตัวหนังสือปกติและใหญ่ */
export async function expectEverySize({ page }: Station, name: string, widths = [360, 600, 1280]) {
  await page.evaluate(() => document.fonts.ready);
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    for (const size of ['large', '']) {
      await page.evaluate((value) => {
        if (value) document.documentElement.dataset.textSize = value;
        else delete document.documentElement.dataset.textSize;
      }, size);
      await expectAccessible(page);
      const file = `test-results/ui/shared-tables-${name}-${width}${size && '-large'}.png`;
      await page.screenshot({ path: file });
    }
  }
}
