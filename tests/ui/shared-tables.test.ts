import {
  calculateBill,
  type OrderCreate,
  orderCreateSchema,
  ticketOrderSchema,
  verifyBill,
} from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { describeTables } from '../../apps/web/src/table-test-data.ts';
import { FakeApi, pairingCode } from './fake-api.ts';
import { FakeTickets } from './fake-tickets.ts';
import { expectAccessible, startWeb } from './web.ts';

const PIN = '7316';
/** เกณฑ์ของ R3 */
const SEEN_WITHIN_MS = 5000;

let web: Awaited<ReturnType<typeof startWeb>>;
let tickets: FakeTickets;
let open: Station[] = [];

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

type StationOptions = {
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
class Station {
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

const startTwo = (options?: StationOptions) =>
  Promise.all([Station.start(1, 'ฝน', options), Station.start(2, 'บอย', options)]);

describe('สองเครื่องที่มีเน็ต', () => {
  it('สั่ง ยกเลิก เริ่มคิดเงิน และปิดบิลที่เครื่องหนึ่ง อีกเครื่องเห็นภายใน 5 วินาที', async () => {
    const [first, second] = await startTwo();
    const seen = async (what: string, wait: () => Promise<void>) => {
      const from = Date.now();
      await wait();
      expect(Date.now() - from, what).toBeLessThan(SEEN_WITHIN_MS);
    };
    await first.order(5, 'โซดา', 'ปลาเส้น');
    await seen('สั่ง', () => second.card(5, 'มีลูกค้า\\s*22.00').waitFor());
    await second.order(5, 'โซดา');
    await seen('สั่งเพิ่ม', () => first.card(5, 'มีลูกค้า\\s*34.00').waitFor());

    await first.card(5).click();
    const round = first.detail(5).getByRole('region', { name: 'รอบที่ 2' });
    await round.getByText(/บอย ที่ จุด 2/).waitFor();
    await first.button('ยกเลิก โซดา รอบที่ 2').click();
    await first.page.getByRole('dialog').getByText('สั่งผิด').click();
    await first.button('ยืนยันยกเลิกรายการ').click();
    await seen('ยกเลิก', () => second.card(5, 'มีลูกค้า\\s*22.00').waitFor());

    await first.pauseTaps();
    await first.startPaying(5, '22.00');
    await seen('เริ่มคิดเงิน', () => second.card(5, 'กำลังคิดเงิน\\s*22.00\\s*ที่ จุด 1').waitFor());
    await first.payCash('22.00');
    await seen('ปิดบิล', () => second.card(5, 'ว่าง').waitFor());

    const [bill] = await first.orders();
    expect(bill?.ticketItems).toHaveLength(2);
    expect(tickets.left('5')).toEqual([]);
    // แถวของโต๊ะที่จ่ายแล้วถูกลบออกจากทั้งสองเครื่อง
    for (const station of [first, second]) {
      await expect
        .poll(() =>
          station.run(`return Promise.all([
            database.tickets.count(), database.ticketItems.count(),
            database.ticketCancels.count(), database.ticketSettlements.count()]);`),
        )
        .toEqual([0, 0, 0, 0]);
    }
  });

  it('แตะโต๊ะว่างเดียวกันแล้วสั่งพร้อมกัน ได้บิลเดียวที่มีรายการของทั้งสองเครื่อง', async () => {
    const [first, second] = await startTwo();
    await first.pick(3, 'โซดา');
    await second.pick(3, 'ปลาเส้น');
    await Promise.all([first.send(3), second.send(3)]);
    for (const station of [first, second]) {
      await station.card(3, 'มีลูกค้า\\s*22.00').waitFor();
      expect(
        await station
          .board()
          .getByRole('button', { name: /^โต๊ะ 3/ })
          .count(),
      ).toBe(1);
    }
    await second.startPaying(3, '22.00');
    await second.payCash('22.00');
    await first.card(3, 'ว่าง').waitFor();
    expect(tickets.left('3')).toEqual([]);
  });

  it('สั่งสลับกันหลายรอบ ทุกเครื่องได้รายการครบ ไม่ซ้ำ และยอดเท่ากัน', async () => {
    const [first, second] = await startTwo();
    for (let round = 0; round < 5; round += 1) {
      await Promise.all([first.order(2, 'โซดา'), second.order(2, 'ปลาเส้น')]);
    }
    const lines = [
      { unitPriceSatang: 1200, qtyMilli: 5000 },
      { unitPriceSatang: 1000, qtyMilli: 5000 },
    ].map(
      (line) => ({ ...line, sellBy: 'piece', modifiersSatang: 0, taxCategory: 'vat' }) as const,
    );
    const { totalSatang } = calculateBill({ lines, vatRateBp: 700 });
    const total = (totalSatang / 100).toFixed(2);
    for (const station of [first, second]) {
      await station.card(2, `มีลูกค้า\\s*${total}`).waitFor();
      const { tickets: rows } = await station.where();
      expect(rows[0]?.items.toSorted()).toEqual([
        ...Array.from({ length: 5 }, () => 'ปลาเส้น 1'),
        ...Array.from({ length: 5 }, () => 'โซดา 1'),
      ]);
    }
  }, 60_000);

  it('กดคิดเงินพร้อมกัน เข้าได้เครื่องเดียว อีกเครื่องเห็นว่าใครคิดเงินที่จุดไหน', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    await Promise.all([first.askToPay(5, '12.00'), second.askToPay(5, '12.00')]);
    const paying = (station: Station) => station.button('รับเงิน 12.00');
    const blocked = (station: Station) => station.text(/^กำลังคิดเงินที่ จุด/);
    await Promise.all(
      [first, second].map((station) => paying(station).or(blocked(station)).first().waitFor()),
    );
    const counts = await Promise.all([first, second].map((station) => paying(station).count()));
    expect(counts.toSorted()).toEqual([0, 1]);
    const [winner, loser] = counts[0] === 1 ? [first, second] : [second, first];
    const name = winner === first ? ['ฝน', 'จุด 1'] : ['บอย', 'จุด 2'];
    await loser.text(`กำลังคิดเงินที่ ${name[1]}`).waitFor();
    await loser
      .detail(5)
      .getByText(name[0] ?? '', { exact: true })
      .waitFor();
    expect(await loser.button('สั่งเพิ่ม').count()).toBe(0);
    expect(await loser.button('ยกเลิกทั้งโต๊ะ').count()).toBe(0);
    // กดออกแล้วอีกเครื่องคิดเงินต่อได้
    await winner.pauseTaps();
    await winner.button('หน้าโต๊ะ').click();
    await loser.button('คิดเงิน 12.00').click();
    await paying(loser).waitFor();
    await loser.pauseTaps();
    await loser.payCash('12.00');
    await winner.card(5, 'ว่าง').waitFor();
  });

  it('คิดเงินแทน เครื่องเดิมหยุดและบอกก่อนรับเงิน', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await first.startPaying(5, '12.00');
    await second.card(5, 'กำลังคิดเงิน').click();
    await second.button('คิดเงินที่เครื่องนี้แทน').click();
    await second.button('รับเงิน 12.00').waitFor();
    await first.dialog('จุด 2 คิดเงินแทนแล้ว').waitFor();
    await first.dialog('จุด 2 คิดเงินแทนแล้ว').getByRole('button', { name: 'กลับไปที่โต๊ะ' }).click();
    await first.card(5, 'กำลังคิดเงิน\\s*12.00\\s*ที่ จุด 2').waitFor();
    await second.pauseTaps();
    await second.payCash('12.00');
    await first.card(5, 'ว่าง').waitFor();
    expect(tickets.claims).toEqual(['5 จุด 1', '5 จุด 2']);
  });

  it('รายการเปลี่ยนระหว่างคิดเงิน จอหยุดก่อนรับเงิน แล้วคิดเงินใหม่ได้ครบ', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    // เลือกค้างไว้ก่อนโต๊ะถูกจอง จึงกดสั่งได้ระหว่างอีกเครื่องคิดเงิน
    await second.pick(5, 'ปลาเส้น');
    await first.startPaying(5, '12.00');
    await second.send(5);
    const changed = first.dialog('รายการของโต๊ะ 5 เปลี่ยน');
    await changed.getByRole('button', { name: 'กลับไปที่โต๊ะ' }).click();
    await first.pauseTaps();
    await first.startPaying(5, '22.00');
    await first.payCash('22.00');
    await second.card(5, 'ว่าง').waitFor();
  });

  it('รับเงินบางส่วนแล้วรายการเพิ่ม ปิดบิลเดิมได้ รายการใหม่ยังค้างที่โต๊ะ', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    await second.pick(5, 'ปลาเส้น');
    await first.startPaying(5, '12.00');
    await first.button('รับเงิน 12.00').click();
    await first.pauseTaps();
    await first.button('5').click();
    await first.button('รับ 5.00').click();
    await first.page.getByRole('list', { name: 'ยอดที่รับแล้ว' }).getByRole('listitem').waitFor();
    await second.send(5);
    await first.text('รายการที่เพิ่มยังค้างอยู่ที่โต๊ะ').waitFor();
    await first.pauseTaps();
    await first.button('พอดี').click();
    await first.button('ปิดบิล').click();
    await first.page.getByRole('region', { name: 'ปิดบิลแล้ว' }).waitFor();
    expect((await first.orders())[0]).toMatchObject({ totalSatang: 1200 });
    await first.button('กลับไปหน้าโต๊ะ').click();
    for (const station of [first, second]) await station.card(5, 'มีลูกค้า\\s*10.00').waitFor();
    expect(tickets.left('5')).toEqual(['ปลาเส้น 1']);
  });

  it('ร้านเห็นโต๊ะเดิมครบเมื่อจับคู่เครื่องใหม่', async () => {
    const first = await Station.start(1, 'ฝน');
    await first.order(5, 'โซดา', 'ปลาเส้น');
    await first.order(1, 'โซดา');
    await expect.poll(() => tickets.left('1')).toEqual(['โซดา 1']);
    const fresh = await Station.start(2, 'บอย');
    await fresh.card(5, 'มีลูกค้า\\s*22.00').waitFor();
    await fresh.card(1, 'มีลูกค้า\\s*12.00').waitFor();
  });
});

describe('คำขอหรือคำตอบมาช้า', () => {
  it('คำตอบของการส่งหายแล้วเครื่องอื่นจ่าย รายการที่จ่ายแล้วไม่ค้างและไม่ถูกเก็บเงินซ้ำ', async () => {
    const [first, second] = await startTwo();
    let isLost = true;
    first.api.beforePushReply = async () => !isLost;
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า\\s*12.00').waitFor();
    await second.startPaying(5, '12.00');
    await second.payCash('12.00');
    await expect.poll(() => tickets.left('5')).toEqual([]);
    // ถามโต๊ะอย่างน้อยหนึ่งรอบระหว่างที่ยังไม่รู้ว่าเซิร์ฟเวอร์รับแล้ว
    await first.page.waitForTimeout(4000);
    expect((await first.pending()).map(({ type }) => type)).toEqual(['ticket.order']);
    // สั่งเพิ่มในโต๊ะเดิมก่อนรู้ว่ารอบแรกจ่ายแล้ว
    await first.order(5, 'ปลาเส้น');
    isLost = false;
    await expect.poll(async () => (await first.pending()).length, { timeout: 30_000 }).toBe(0);
    await first.card(5, 'มีลูกค้า\\s*10.00').waitFor();
    await second.button('กลับไปหน้าโต๊ะ').click();
    await second.card(5, 'มีลูกค้า\\s*10.00').waitFor();
    await first.startPaying(5, '10.00');
    await first.payCash('10.00');
    await second.card(5, 'ว่าง').waitFor();
    expect(tickets.left('5')).toEqual([]);
  }, 60_000);

  it('คำขอถามโต๊ะค้างจนรอบใหม่ถูกจ่ายที่เครื่องอื่น โต๊ะกลับมาว่างเอง', async () => {
    const [first, second] = await startTwo();
    let isHolding = false;
    let release = () => {};
    await first.context.route('**/v1/tickets?*', async (route) => {
      if (isHolding) {
        isHolding = false;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      await route.fallback();
    });
    await first.pick(5, 'โซดา');
    isHolding = true;
    // หน้าสั่งถามทุก 30 วินาที
    await expect.poll(() => isHolding, { timeout: 40_000 }).toBe(false);
    await first.send(5);
    await second.card(5, 'มีลูกค้า').waitFor();
    await second.startPaying(5, '12.00');
    await second.payCash('12.00');
    await expect.poll(() => tickets.left('5')).toEqual([]);
    release();
    await first.card(5, 'ว่าง').waitFor();
    expect((await first.where()).tickets).toEqual([]);
  }, 90_000);

  it('บิลก่อนหน้าของโต๊ะยังไม่ถึงเซิร์ฟเวอร์ ต้องถามก่อนคิดเงินรอบใหม่', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    await second.pick(5, 'ปลาเส้น');
    await first.startPaying(5, '12.00');
    let isBlocked = true;
    await first.context.route('**/v1/sync/push', (route) =>
      isBlocked ? route.abort('connectionreset') : route.fallback(),
    );
    await first.payCash('12.00');
    await first.button('กลับไปหน้าโต๊ะ').click();
    await second.send(5);
    await first.card(5, 'มีลูกค้า\\s*10.00').waitFor();
    await first.askToPay(5, '10.00');
    await first.button('ถามแล้ว คิดเงินต่อ').waitFor();
    isBlocked = false;
    await expect.poll(async () => (await first.pending()).length, { timeout: 30_000 }).toBe(0);
    await first.button('กลับไปที่โต๊ะ').click();
    await first.pauseTaps();
    await first.button('คิดเงิน 10.00').click();
    await first.button('รับเงิน 10.00').waitFor();
    await second.card(5, 'กำลังคิดเงิน').waitFor();
  }, 60_000);

  it('เลือกค้างไว้แล้วกลับหน้าโต๊ะ ขณะเครื่องอื่นเปิดโต๊ะเดียวกัน เห็นเป็นโต๊ะเดียว', async () => {
    const [first, second] = await startTwo();
    await first.pick(3, 'โซดา');
    await second.order(3, 'ปลาเส้น');
    await first.run('await sync.pollTicketsNow();');
    await first.button('หน้าโต๊ะ').click();
    await first.card(3).waitFor();
    expect(await first.card(3).count()).toBe(1);
    expect((await first.where()).tickets).toEqual([
      { table: '3', draft: ['โซดา 1'], items: ['ปลาเส้น 1'] },
    ]);
  });

  it('รอบที่เลือกค้างไว้ย้ายไปบิลใหม่ของโต๊ะ เมื่อบิลเดิมจ่ายที่เครื่องอื่นแล้ว', async () => {
    const [first, second] = await startTwo();
    await second.order(3, 'ปลาเส้น');
    await first.card(3, 'มีลูกค้า').waitFor();
    await first.pick(3, 'โซดา');
    await first.button('หน้าโต๊ะ').click();
    await second.startPaying(3, '10.00');
    await second.payCash('10.00');
    const draft = ['โซดา 1'];
    const tables = async () => (await first.where()).tickets;
    await expect.poll(tables, { timeout: 10_000 }).toEqual([{ table: '3', draft, items: [] }]);
    await second.button('กลับไปหน้าโต๊ะ').click();
    await second.order(3, 'ปลาเส้น');
    await expect
      .poll(tables, { timeout: 10_000 })
      .toEqual([{ table: '3', draft, items: ['ปลาเส้น 1'] }]);
    await first.card(3).click();
    await first.button('สั่งต่อ').click();
    await first.pauseTaps();
    await first.send(3);
    await second.card(3, 'มีลูกค้า\\s*22.00').waitFor();
  });
});

describe('เน็ตหลุด', () => {
  it('จองแล้วเน็ตหลุด รับเงินและปิดบิลได้เลย แล้วส่งเองเมื่อเน็ตกลับมา', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await first.startPaying(5, '12.00');
    await first.setOnline(false);
    const from = Date.now();
    await first.payCash('12.00');
    expect(Date.now() - from).toBeLessThan(5000);
    await second.card(5, 'กำลังคิดเงิน').waitFor();
    await first.setOnline(true);
    await second.card(5, 'ว่าง').waitFor();
    expect(tickets.left('5')).toEqual([]);
    // ห้ามเลิกจองก่อนบิลถึงเซิร์ฟเวอร์
    expect(tickets.claims).toEqual(['5 จุด 1']);
  });

  it('สั่งได้ บอกเวลาของข้อมูลและรอบที่รอส่ง เน็ตกลับมาแล้วถึงทุกเครื่องเอง', async () => {
    const [first, second] = await startTwo();
    await second.order(5, 'โซดา');
    await first.card(5, 'มีลูกค้า\\s*12.00').waitFor();
    await first.setOnline(false);
    await first.text(/ไม่มีเน็ต โต๊ะของเครื่องอื่นเป็นข้อมูลเมื่อ .*\d\d:\d\d/).waitFor();
    await first.order(5, 'ปลาเส้น');
    await first.order(1, 'โซดา');
    await first.card(5).click();
    await first
      .detail(5)
      .getByRole('region', { name: 'รอบที่ 2' })
      .getByText('รอส่ง', { exact: true })
      .waitFor();
    expect(tickets.left('5')).toEqual(['โซดา 1']);
    await first.setOnline(true);
    await second.card(5, 'มีลูกค้า\\s*22.00').waitFor();
    await second.card(1, 'มีลูกค้า\\s*12.00').waitFor();
    await first.text(/ไม่มีเน็ต โต๊ะของเครื่องอื่น/).waitFor({ state: 'hidden' });
    expect(await first.page.getByText('รอส่ง', { exact: true }).count()).toBe(0);
  });

  it('คิดเงินโดยไม่ได้จองต้องยืนยันคำเตือนก่อน', async () => {
    const [first] = await startTwo();
    await first.order(5, 'โซดา');
    await expect.poll(() => tickets.left('5')).toEqual(['โซดา 1']);
    await first.setOnline(false);
    const from = Date.now();
    await first.askToPay(5, '12.00');
    await first.page.getByRole('heading', { name: 'คิดเงินโดยไม่มีเน็ต' }).waitFor();
    expect(Date.now() - from).toBeLessThan(4500);
    await first.button('กลับไปที่โต๊ะ').click();
    await first.pauseTaps();
    await first.button('คิดเงิน 12.00').click();
    await first.pauseTaps();
    await first.button('ถามแล้ว คิดเงินต่อ').click();
    await first.button('รับเงิน 12.00').waitFor();
    await first.pauseTaps();
    await first.payCash('12.00');
    expect(await first.orders()).toHaveLength(1);
  });

  it('เน็ตหลุดขณะเครื่องอื่นคิดเงินอยู่ ยังสั่งได้แต่บอกให้ถามก่อน', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    await second.startPaying(5, '12.00');
    await first.card(5, 'กำลังคิดเงิน').click();
    await first.text('กำลังคิดเงินที่ จุด 2').waitFor();
    await first.setOnline(false);
    await first.text('ข้อมูลล่าสุดคือ จุด 2 กำลังคิดเงินโต๊ะนี้').waitFor();
    await first.pauseTaps();
    await first.button('สั่งเพิ่ม').click();
    await first.text('กำลังสั่ง').waitFor();
  });

  it('เซิร์ฟเวอร์ไม่ว่างถือเหมือนไม่มีเน็ต และตอบเกิน 3 วินาทีแล้วการจองที่ได้ช้าถูกเลิกเอง', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    const { promise: until, resolve: answer } = Promise.withResolvers<void>();
    first.api.slowReply = { to: 'POST /v1/tickets/', until };
    await first.askToPay(5, '12.00');
    await first.button('ถามแล้ว คิดเงินต่อ').waitFor();
    await first.button('กลับไปที่โต๊ะ').click();
    answer();
    first.api.slowReply = null;
    await expect.poll(() => tickets.claims, { timeout: 8000 }).toEqual(['5 จุด 1', '5 เลิก']);
    await second.startPaying(5, '12.00');
  });

  it('ร้านที่มีจุดเดียวไม่ต้องยืนยัน และไม่เห็นข้อความเรื่องเครื่องอื่น', async () => {
    const only = await Station.start(1, 'ฝน', { registerCount: 1 });
    await only.setOnline(false);
    await only.order(5, 'โซดา');
    await only.startPaying(5, '12.00');
    await only.payCash('12.00');
    await only.button('กลับไปหน้าโต๊ะ').click();
    await only.card(5, 'ว่าง').waitFor();
    expect(await only.page.getByText(/เครื่องอื่น|รอส่ง$/).count()).toBe(0);
  });
});

describe('เครื่องรับออเดอร์อย่างเดียว', () => {
  it('สั่งและยกเลิกได้โดยไม่เปิดกะ ไม่มีหน้ารับเงินกับกะ แล้วจุดรับเงินคิดเงินต่อ', async () => {
    const [first, phone] = await startTwo({ orderOnly: 2 });
    expect(await phone.tabs()).toEqual(['โต๊ะ', 'สินค้า']);
    expect(await phone.button('ขายหน้าร้าน').count()).toBe(0);
    await phone.order(5, 'โซดา', 'ปลาเส้น');
    await first.card(5, 'มีลูกค้า\\s*22.00').waitFor();
    await phone.card(5).click();
    const detail = phone.detail(5);
    await detail.getByText('เครื่องนี้รับออเดอร์อย่างเดียว คิดเงินที่ จุด 1').waitFor();
    expect(await detail.innerText()).toMatch(/ยอดตอนนี้\s*22\.00/);
    expect(await detail.getByRole('button', { name: /^คิดเงิน/ }).count()).toBe(0);

    await phone.button('ยกเลิก ปลาเส้น รอบที่ 1').click();
    await phone.page.getByRole('dialog').getByText('สั่งผิด').click();
    await phone.button('ยืนยันยกเลิกรายการ').click();
    await first.card(5, 'มีลูกค้า\\s*12.00').waitFor();
    await first.startPaying(5, '12.00');
    // จองที่จุดรับเงินแล้ว เครื่องนี้แย่งไปคิดเงินไม่ได้
    await phone.text('กำลังคิดเงินที่ จุด 1').waitFor();
    expect(await phone.button('คิดเงินที่เครื่องนี้แทน').count()).toBe(0);
    await first.payCash('12.00');
    await phone.card(5, 'ว่าง').waitFor();
    expect(await phone.orders()).toEqual([]);
  });

  it('จุดรับเงินที่ไม่มีเน็ตต้องยืนยันก่อน เพราะเครื่องรับออเดอร์อาจสั่งเพิ่มไปแล้ว', async () => {
    const [first, phone] = await startTwo({ orderOnly: 2 });
    await phone.setOnline(false);
    await phone.order(5, 'โซดา');
    await phone.setOnline(true);
    await first.card(5, 'มีลูกค้า\\s*12.00').waitFor({ timeout: 20_000 });
    await first.setOnline(false);
    await phone.order(5, 'ปลาเส้น');
    await expect.poll(() => tickets.left('5')).toEqual(['โซดา 1', 'ปลาเส้น 1']);
    await first.askToPay(5, '12.00');
    await first.button('ถามแล้ว คิดเงินต่อ').waitFor();
    expect(await first.button('รับเงิน 12.00').count()).toBe(0);
  });

  it('จุดที่เพิ่งเปลี่ยนยังรับเงินได้จนปิดกะ จุดรับเงินที่ไม่มีเน็ตจึงต้องยืนยันก่อน', async () => {
    const [first, second] = await startTwo();
    for (const station of [first, second]) await station.setTakesPayment(2, false);
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า\\s*12.00').waitFor();
    await first.setOnline(false);
    await second.startPaying(5, '12.00');
    await second.payCash('12.00');
    await first.askToPay(5, '12.00');
    await first.button('ถามแล้ว คิดเงินต่อ').waitFor();
  });

  it('เปลี่ยนขณะเปิดกะ ยังรับเงินได้จนปิดกะ แล้วสลับกลับได้โดยรอบที่เลือกค้างไม่หาย', async () => {
    const station = await Station.start(2, 'บอย', { hasRealShift: true });
    await station.order(5, 'โซดา');
    await station.setTakesPayment(2, false);
    expect(await station.tabs()).toContain('กะ');
    await station.startPaying(5, '12.00');
    await station.payCash('12.00');
    await station.button('กลับไปหน้าโต๊ะ').click();

    await station.goTo('กะ');
    await station.closeShift({ 'ธนบัตร 1,000': 1, 'เหรียญ 10': 1, 'เหรียญ 1': 2 });
    expect(await station.button('เปิดกะใหม่').count()).toBe(0);
    await station.button('ไปที่โต๊ะ').click();
    await station.board().waitFor();
    await expect.poll(station.tabs).toEqual(['โต๊ะ', 'สินค้า']);

    await station.pick(1, 'โซดา', 'ปลาเส้น');
    await station.setTakesPayment(2, true);
    await station.openShift();
    await station.text('กำลังสั่ง').waitFor();
    expect(await station.where()).toMatchObject({ cart: ['โซดา 1', 'ปลาเส้น 1'], at: '1 order' });
    await expect.poll(station.tabs).toEqual(['ขาย', 'บิล', 'สินค้า', 'กะ']);
    await station.pauseTaps();
    await station.send(1);
  });
});

describe('ย้ายและรวมโต๊ะ', () => {
  it('ย้ายไปโต๊ะว่าง ทุกอย่างตามไป โต๊ะเดิมว่าง อีกเครื่องเห็นภายใน 5 วินาที และบิลใช้ชื่อโต๊ะใหม่', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา', 'ปลาเส้น');
    await first.card(5).click();
    await first.button('ยกเลิก โซดา รอบที่ 1').click();
    await first.page.getByRole('dialog').getByText('สั่งผิด').click();
    await first.button('ยืนยันยกเลิกรายการ').click();
    await first.text('ยกเลิกรายการแล้ว').waitFor();
    await first.pick(5, 'โซดา');
    await first.button('หน้าโต๊ะ').click();
    await second.card(5, 'มีลูกค้า\\s*10.00').waitFor();
    await first.pauseTaps();
    await first.startMoving(5, 3);
    await first.text('รอบที่ยังไม่สั่งตามไปด้วย').waitFor();
    // แตะรัว ๆ ได้ผลครั้งเดียว
    const from = Date.now();
    await first.button('ย้ายไปโต๊ะ 3').dblclick();
    await second.card(3, 'มีลูกค้า\\s*10.00').waitFor();
    expect(Date.now() - from).toBeLessThan(SEEN_WITHIN_MS);
    expect(tickets.moves).toEqual(['5 ไป 3']);
    for (const station of [first, second]) await station.card(5, 'ว่าง').waitFor();
    const detail = first.detail(3);
    await detail.getByText('ยกเลิกแล้ว', { exact: true }).waitFor();
    await detail.getByText('จากโต๊ะ 5').waitFor();
    await detail.getByRole('region', { name: 'ยังไม่สั่ง' }).getByText('1 โซดา').waitFor();

    await first.pick(3);
    await first.send(3);
    await first.startPaying(3, '22.00');
    await first.payCash('22.00');
    const [bill] = await first.orders();
    expect(bill?.table?.name).toBe('3');
    await second.card(3, 'ว่าง').waitFor();
    expect(tickets.left('3')).toEqual([]);
  }, 60_000);

  it('รวมกับโต๊ะที่มีลูกค้า เห็นยอดก่อนยืนยัน แล้วโต๊ะเดิมรับลูกค้าใหม่ได้โดยไม่ปนกัน', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.order(1, 'ปลาเส้น');
    await first.card(1, 'มีลูกค้า\\s*10.00').waitFor();
    await first.startMoving(5, 1);
    const confirm = first.detail(5);
    expect(await confirm.innerText()).toMatch(
      /โต๊ะ 1\s+10\.00\s+โต๊ะ 5\s+12\.00\s+รวมที่โต๊ะ 1\s+22\.00/,
    );
    await first.button('รวมเข้าโต๊ะ 1').click();
    await first.detail(1).getByText('จากโต๊ะ 5').waitFor();
    await second.card(1, 'มีลูกค้า\\s*22.00').waitFor();
    await second.order(5, 'ปลาเส้น');
    await first.card(5, 'มีลูกค้า\\s*10.00').waitFor();
    await first.startPaying(1, '22.00');
    await first.payCash('22.00');
    await second.card(1, 'ว่าง').waitFor();
    expect(tickets.left('5')).toEqual(['ปลาเส้น 1']);
    expect(tickets.moves).toEqual(['5 ไป 1']);
  }, 60_000);

  it('ไม่มีเน็ตก็ย้าย รวม และรับลูกค้าใหม่ที่โต๊ะเดิมได้ แล้วส่งเองโดยโต๊ะไม่กระโดดกลับ', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await first.order(1, 'ปลาเส้น');
    await second.card(1, 'มีลูกค้า\\s*10.00').waitFor();
    await first.setOnline(false);
    await first.text(/ไม่มีเน็ต โต๊ะของเครื่องอื่น/).waitFor();
    await first.move(5, 3);
    await first.merge(1, 3);
    await first.order(5, 'ปลาเส้น', 'ปลาเส้น');
    await second.order(3, 'โซดา');
    // ได้คำตอบก่อนงานถึงเซิร์ฟเวอร์ โต๊ะต้องอยู่ที่ซึ่งคนขายย้ายไป
    let isBlocked = true;
    await first.context.route('**/v1/sync/push', (route) =>
      isBlocked ? route.abort('connectionreset') : route.fallback(),
    );
    await first.setOnline(true);
    await first.text(/ไม่มีเน็ต โต๊ะของเครื่องอื่น/).waitFor({ state: 'hidden' });
    await first.card(3, 'มีลูกค้า\\s*34.00').waitFor();
    await first.card(5, 'มีลูกค้า\\s*20.00').waitFor();
    await first.card(1, 'ว่าง').waitFor();
    isBlocked = false;
    await second.card(3, 'มีลูกค้า\\s*34.00').waitFor({ timeout: 30_000 });
    await second.card(5, 'มีลูกค้า\\s*20.00').waitFor();
    await second.card(1, 'ว่าง').waitFor();
    await expect
      .poll(() => first.run('return database.state.get("sentMoves").then((row) => row ?? null);'))
      .toBe(null);
    await first.card(3, 'มีลูกค้า\\s*34.00').waitFor();
    expect(await first.page.getByText(/ไม่ได้อยู่ที่โต๊ะ/).count()).toBe(0);
  }, 90_000);

  it('สองเครื่องย้ายโต๊ะเดียวกันไปคนละที่ ถึงก่อนมีผล ทุกเครื่องเห็นที่เดียวกัน และเครื่องที่ไม่มีผลบอก', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    await first.setOnline(false);
    await first.move(5, 2);
    await second.move(5, 3);
    await expect.poll(() => tickets.moves).toEqual(['5 ไป 3']);
    await first.setOnline(true);
    await first
      .text('โต๊ะ 5 ไม่ได้อยู่ที่โต๊ะ 2 เพราะเครื่องอื่นย้ายหรือคิดเงิน ตอนนี้อยู่ที่โต๊ะ 3')
      .waitFor({ timeout: 30_000 });
    for (const station of [first, second]) {
      await station.card(3, 'มีลูกค้า\\s*12.00').waitFor();
      await station.card(2, 'ว่าง').waitFor();
    }
    expect(tickets.moves).toEqual(['5 ไป 3', '5 ไป 2 ไม่มีผล']);
    await first.button('รับทราบ').click();
    await first.text(/ไม่ได้อยู่ที่โต๊ะ 2/).waitFor({ state: 'hidden' });
  }, 60_000);

  it('โต๊ะที่รวมมาก่อนแล้วตามบิลหลักกลับไปด้วย เมื่อการรวมครั้งหลังไม่มีผล', async () => {
    const [first, second] = await startTwo();
    await first.order(3, 'โซดา');
    await first.order(5, 'โซดา');
    await first.order(1, 'ปลาเส้น');
    await first.merge(3, 5);
    await second.card(5, 'มีลูกค้า\\s*24.00').waitFor();
    await second.card(1, 'มีลูกค้า').waitFor();
    await first.setOnline(false);
    await first.merge(5, 1);
    await second.move(5, 2);
    await expect.poll(() => tickets.moves).toEqual(['3 ไป 5', '5 ไป 2']);
    await first.setOnline(true);
    await first.text(/^โต๊ะ 5 ไม่ได้อยู่ที่โต๊ะ 1 .*ตอนนี้อยู่ที่โต๊ะ 2$/).waitFor({ timeout: 30_000 });
    for (const station of [first, second]) {
      await station.card(2, 'มีลูกค้า\\s*24.00').waitFor();
      await station.card(1, 'มีลูกค้า\\s*10.00').waitFor();
    }
    expect(tickets.moves).toEqual(['3 ไป 5', '5 ไป 2', '5 ไป 1 ไม่มีผล']);
  }, 60_000);

  it.each([
    { draftAt: 5, foundAt: 1 },
    { draftAt: 1, foundAt: 3 },
  ])(
    'การย้ายไม่มีผล จอบอกว่ารอบที่ยังไม่สั่งของโต๊ะ $draftAt ไปอยู่ที่โต๊ะ $foundAt',
    async ({ draftAt, foundAt }) => {
      const [first, second] = await startTwo();
      await first.order(5, 'โซดา');
      if (draftAt === 5) await first.order(1, 'โซดา');
      await second.card(5, 'มีลูกค้า').waitFor();
      await first.pick(draftAt, 'ปลาเส้น');
      await first.button('หน้าโต๊ะ').click();
      await first.pauseTaps();
      await first.setOnline(false);
      await first.merge(5, 1);
      await second.move(5, 3);
      await expect.poll(() => tickets.moves).toEqual(['5 ไป 3']);
      await first.setOnline(true);
      await first
        .text(new RegExp(`ตอนนี้อยู่ที่โต๊ะ 3 รอบที่ยังไม่สั่งอยู่ที่โต๊ะ ${foundAt} ตรวจว่า`))
        .waitFor({ timeout: 40_000 });
    },
    90_000,
  );

  it('คำตอบของการส่งหาย ระหว่างนั้นเห็นที่ซึ่งย้ายไป แล้วกลับมาตรงกับเซิร์ฟเวอร์เอง', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    await expect.poll(async () => (await first.pending()).length).toBe(0);
    await first.setOnline(false);
    await first.move(5, 2);
    await second.move(5, 3);
    let isLost = true;
    first.api.beforePushReply = async () => !isLost;
    await first.setOnline(true);
    await expect.poll(() => tickets.moves.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    isLost = false;
    await first.card(3, 'มีลูกค้า\\s*12.00').waitFor({ timeout: 30_000 });
    await first.card(2, 'ว่าง').waitFor();
    // การส่งซ้ำเว้นห่างขึ้นทุกครั้ง
    await first.text(/โต๊ะ 5 ไม่ได้อยู่ที่โต๊ะ 2/).waitFor({ timeout: 40_000 });
  }, 90_000);

  it('โต๊ะที่เครื่องอื่นกำลังคิดเงินย้ายไม่ได้และรวมเข้าไปไม่ได้', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await first.order(1, 'โซดา');
    await first.order(2, 'ปลาเส้น');
    await second.card(2, 'มีลูกค้า').waitFor();
    await first.startMoving(1, 5);
    await second.startPaying(5, '12.00');
    // จองหลังแตะปลายทางแล้ว ต้องเลือกใหม่
    await first.text('โต๊ะ 5 เพิ่งเปลี่ยนที่เครื่องอื่น เลือกโต๊ะอีกครั้ง').waitFor();
    const paying = first.destination(1, 5, 'กำลังคิดเงิน\\s*12.00\\s*ที่ จุด 2');
    expect(await paying.getAttribute('aria-disabled')).toBe('true');
    await paying.click({ force: true });
    expect(await first.button('รวมเข้าโต๊ะ 5').count()).toBe(0);
    await first.pauseTaps();
    await first.button('ไม่ย้าย').click();
    await first.pauseTaps();
    await first.card(5).click();
    await first.text('กำลังคิดเงินที่ จุด 2').waitFor();
    expect(await first.button('ย้ายโต๊ะ').count()).toBe(0);
    expect(tickets.moves).toEqual([]);
  }, 60_000);

  it('อีกเครื่องสั่งเพิ่มที่ปลายทางขณะยืนยัน ยอดบนจอเปลี่ยนตาม และโต๊ะที่เพิ่งมีลูกค้าต้องเลือกใหม่', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.order(1, 'ปลาเส้น');
    await first.card(1, 'มีลูกค้า').waitFor();
    await first.startMoving(5, 1);
    await second.order(1, 'ปลาเส้น');
    await first.detail(5).getByText('32.00').waitFor();
    await first.button('เลือกโต๊ะอื่น').click();
    await first.pauseTaps();
    await first.destination(5, 3).click();
    await first.button('ย้ายไปโต๊ะ 3').waitFor();
    await second.order(3, 'โซดา');
    await first.text('โต๊ะ 3 เพิ่งเปลี่ยนที่เครื่องอื่น เลือกโต๊ะอีกครั้ง').waitFor();
    expect(await first.button('ย้ายไปโต๊ะ 3').count()).toBe(0);
  }, 60_000);

  it('กำลังเลือกอาหารให้โต๊ะที่อีกเครื่องเพิ่งย้าย รอบนั้นเข้าบิลเดิมที่โต๊ะใหม่', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    await second.pick(5, 'ปลาเส้น');
    await first.move(5, 3);
    await expect.poll(() => tickets.moves).toEqual(['5 ไป 3']);
    await second.run('await sync.pollTicketsNow();');
    await second.button(/^สั่งเข้าโต๊ะ 5\s*\d/).click();
    await second.text('สั่งเข้าโต๊ะ 3 แล้ว').waitFor();
    for (const station of [first, second]) {
      await station.card(3, 'มีลูกค้า\\s*22.00').waitFor();
      await station.card(5, 'ว่าง').waitFor();
    }
  }, 60_000);

  it('โต๊ะที่มีแต่รอบที่ยังไม่สั่งย้ายและรวมในเครื่องเดียว ไม่ส่งงาน', async () => {
    const [first] = await startTwo();
    await first.pick(5, 'โซดา');
    await first.button('หน้าโต๊ะ').click();
    await first.pauseTaps();
    await first.move(5, 3);
    await first.card(3, 'ยังไม่สั่ง').waitFor();
    await first.order(1, 'ปลาเส้น');
    await first.merge(3, 1);
    expect((await first.where()).tickets).toEqual([
      { table: '1', draft: ['โซดา 1'], items: ['ปลาเส้น 1'] },
    ]);
    expect(tickets.moves).toEqual([]);
  }, 60_000);

  it('เครื่องรับออเดอร์ย้ายโต๊ะได้', async () => {
    const [first, phone] = await startTwo({ orderOnly: 2 });
    await phone.order(5, 'โซดา');
    await phone.page.setViewportSize({ width: 360, height: 800 });
    await phone.move(5, 3);
    await phone.button('ทุกโต๊ะ').click();
    await phone.card(5, 'ว่าง').waitFor();
    await first.card(3, 'มีลูกค้า\\s*12.00').waitFor();
  }, 60_000);

  it('รวมแล้วส่วนลดของทั้งสองโต๊ะถูกล้าง ย้ายอย่างเดียวส่วนลดยังอยู่', async () => {
    const [first] = await startTwo();
    await first.order(5, 'โซดา');
    await first.order(1, 'ปลาเส้น');
    const discounts = () =>
      first.run(`const { tickets } = await sync.readTables(database);
        return Object.fromEntries(tickets.map(({ tableName, bill }) => [tableName, bill?.discount ?? null]));`);
    const discount = { type: 'percent', valueBp: 1000 };
    await first.run(`for (const row of await database.tickets.toArray()) {
      const { items } = (await sync.readTables(database)).tickets.find(({ id }) => id === row.id);
      const bill = { ...sync.EMPTY_CART, lines: sync.mergeOrdered(items), discount: ${JSON.stringify(discount)} };
      await database.tickets.put({ ...row, bill });
    }`);
    await first.move(5, 3);
    expect(await discounts()).toEqual({ 1: discount, 3: discount });
    await first.startMoving(3, 1);
    await first.text('ส่วนลดที่ใส่ไว้จะถูกล้าง').waitFor();
    await first.button('รวมเข้าโต๊ะ 1').click();
    await first.text('รวมโต๊ะ 3 เข้าโต๊ะ 1 แล้ว').waitFor();
    expect(await discounts()).toEqual({ 1: null });
  }, 60_000);
});

const sumOf = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);

describe('แยกบิล', () => {
  it('แยกตามรายการจนครบ ได้บิลคนละใบ ยอดรวมเท่าเดิม ทุกชิ้นถูกคิดเงินครั้งเดียว แล้วโต๊ะว่าง', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา', 'โซดา', 'ปลาเส้น');
    await first.order(5, 'โซดา', 'นมกล่องจืด');
    await first.startSplit(5);
    const panel = first.splitting(5);
    await panel.getByText('มี 3 ชิ้นละ 12.00').waitFor();
    expect(await first.button('คิดเงินบิลนี้ 0.00').isDisabled()).toBe(true);
    await first.choose(5, 'โซดา', 'ปลาเส้น');
    expect(await panel.innerText()).toMatch(/เหลือที่โต๊ะ\s+37\.50/);
    await first.paySplit('22.00');
    const closed = first.page.getByRole('region', { name: 'ปิดบิลแล้ว' });
    expect(await closed.innerText()).toMatch(/ยังไม่จ่าย\s+37\.50/);
    await second.card(5, 'มีลูกค้า\\s*37.50').waitFor();

    await first.splitNext();
    await first.choose(5, 'โซดา', 'โซดา');
    await first.paySplit('24.00');
    await first.splitNext();
    await first.choose(5, 'นมกล่องจืด');
    await first.paySplit('13.50');
    expect(await first.button('แยกบิลคนต่อไป').count()).toBe(0);
    await second.card(5, 'ว่าง').waitFor();

    const bills = await first.orders();
    expect(bills.map(({ totalSatang }) => totalSatang)).toEqual([2200, 2400, 1350]);
    expect(new Set(bills.map(({ document }) => document.docNo)).size).toBe(3);
    const paid = bills.flatMap(({ ticketItems = [] }) => ticketItems);
    for (const { id, qtyMilli } of tickets.items.values()) {
      const rows = paid.filter(({ itemId }) => itemId === id);
      expect(sumOf(rows.map((row) => row.qtyMilli))).toBe(qtyMilli);
      expect(rows.every(({ orderedMilli }) => orderedMilli === qtyMilli)).toBe(true);
    }
    expect(tickets.left('5')).toEqual([]);
    // เซิร์ฟเวอร์ตัดสต๊อกตามแถวของบิล
    const sold = (name: string) =>
      sumOf(
        bills.flatMap(({ lines }) => lines.filter((l) => l.name === name)).map((l) => l.qtyMilli),
      );
    expect(['โซดา', 'ปลาเส้น', 'นมกล่องจืด'].map(sold)).toEqual([3000, 1000, 1000]);
  }, 90_000);

  it('ปิดแอประหว่างบิลที่แยก กลับมาที่บิลเดิม จ่ายแล้วเห็นเฉพาะที่ยังไม่จ่าย และสั่งเพิ่มได้', async () => {
    const [first] = await startTwo();
    await first.order(5, 'โซดา', 'ปลาเส้น');
    await first.startSplit(5);
    await first.choose(5, 'โซดา');
    await first.button('คิดเงินบิลนี้ 12.00').click();
    await first.button('รับเงิน 12.00').waitFor();
    await first.page.reload();
    await first.enter();
    await first.button('รับเงิน 12.00').waitFor();
    await first.pauseTaps();
    await first.payCash('12.00');
    await first.page.reload();
    await first.enter();
    await first.card(5, 'มีลูกค้า\\s*10.00').waitFor();
    await first.order(5, 'โซดา');
    await first.startSplit(5);
    await first.choose(5, 'โซดา', 'ปลาเส้น');
    await first.paySplit('22.00');
    await first.button('กลับไปหน้าโต๊ะ').click();
    await first.card(5, 'ว่าง').waitFor();
    await expect.poll(() => tickets.left('5')).toEqual([]);
  }, 60_000);

  it('โต๊ะที่รวมกันแยกตามโต๊ะเดิมได้ในแตะเดียว', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา', 'ปลาเส้น');
    await first.order(1, 'โซดา');
    await first.merge(5, 1);
    await first.startSplit(1);
    await first.button('เลือกทั้งหมดของโต๊ะ 5').click();
    await first.paySplit('22.00');
    await first.splitNext();
    await first.choose(1, 'โซดา');
    await first.paySplit('12.00');
    await second.card(1, 'ว่าง').waitFor();
    const bills = await first.orders();
    expect(bills.map(({ table }) => table?.name)).toEqual(['1', '1']);
  }, 60_000);

  it('ไม่มีเน็ตแยกบิลได้หลังยืนยันทุกบิล แล้วส่งเองโดยไม่มีรายการค้าง', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    await first.setOnline(false);
    await first.order(5, 'ปลาเส้น');
    await first.startSplit(5);
    const payOffline = async (name: string, total: string) => {
      await first.choose(5, name);
      await first.button(`คิดเงินบิลนี้ ${total}`).click();
      await first.page.getByText(`โต๊ะ 5 ยอด ${total}`).waitFor();
      await first.pauseTaps();
      await first.button('ถามแล้ว คิดเงินต่อ').click();
      await first.button(`รับเงิน ${total}`).waitFor();
      await first.pauseTaps();
      await first.payCash(total);
      await first.pauseTaps();
    };
    await payOffline('โซดา', '12.00');
    await first.splitNext();
    await payOffline('ปลาเส้น', '10.00');
    await first.setOnline(true);
    await second.card(5, 'ว่าง').waitFor({ timeout: 30_000 });
    expect(tickets.left('5')).toEqual([]);
  }, 60_000);

  it('อีกเครื่องยกเลิกรายการที่เลือก จอปรับและบอก ส่วนรายการที่สั่งเพิ่มไม่ขัดจังหวะการรับเงิน', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา', 'โซดา');
    await first.order(5, 'ปลาเส้น');
    await second.card(5, 'มีลูกค้า\\s*34.00').waitFor();
    await first.startSplit(5);
    await first.choose(5, 'โซดา', 'โซดา');
    await second.card(5).click();
    await second.button('ยกเลิก โซดา รอบที่ 1').click();
    await second.page.getByRole('dialog').getByText('สั่งผิด').click();
    await second.button('ยืนยันยกเลิกรายการ').click();
    await first.text('จำนวนถูกลดแล้ว').waitFor();
    // ใส่รายการไว้ก่อนโต๊ะถูกจอง จึงกดสั่งได้ระหว่างที่อีกเครื่องคิดเงิน
    await second.pauseTaps();
    await second.button('หน้าโต๊ะ').or(second.card(5)).first().waitFor();
    if ((await second.card(5).count()) === 0) await second.button('หน้าโต๊ะ').click();
    await second.pick(5, 'นมกล่องจืด');
    await first.button('คิดเงินบิลนี้ 12.00').click();
    await first.button('รับเงิน 12.00').waitFor();
    await first.pauseTaps();
    await second.send(5);
    await first.run('await sync.pollTicketsNow();');
    expect(await first.page.getByRole('dialog').count()).toBe(0);
    await first.payCash('12.00');
    await second.card(5, 'มีลูกค้า\\s*23.50').waitFor();
  }, 60_000);

  it('ส่วนลดใส่แยกในแต่ละบิล ส่วนลดของทั้งโต๊ะถูกล้างและจอบอก', async () => {
    const [first] = await startTwo();
    await first.order(5, 'ปลาเส้น', 'ปลาเส้น');
    const giveDiscount = async (total: string) => {
      await first.button(/^ส่วนลด/).click();
      await first.page.getByRole('dialog').getByRole('button', { name: '5 %' }).click();
      await first.button(/^ลด .* เหลือ/).click();
      await first.button(`รับเงิน ${total}`).waitFor();
      await first.pauseTaps();
    };
    const payOne = async () => {
      await first.choose(5, 'ปลาเส้น');
      await first.button('คิดเงินบิลนี้ 10.00').click();
      await first.button('รับเงิน 10.00').waitFor();
      await first.pauseTaps();
      await giveDiscount('9.50');
      await first.payCash('9.50');
      await first.pauseTaps();
    };
    await first.startPaying(5, '20.00');
    await giveDiscount('19.00');
    await first.button('หน้าโต๊ะ').click();
    await first.card(5).waitFor();
    await first.pauseTaps();
    await first.startSplit(5);
    await first.text('ส่วนลดที่ใส่ไว้ทั้งโต๊ะจะถูกล้าง').waitFor();
    await payOne();
    await first.splitNext();
    await payOne();
    expect((await first.orders()).map(({ totalSatang }) => totalSatang)).toEqual([950, 950]);
  }, 90_000);

  it('หารเท่ากัน รับทีละคน เงินทอนเป็นของคนนั้น เปลี่ยนจำนวนคนได้ แม้ปิดแอประหว่างทาง', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา', 'โซดา', 'โซดา', 'ปลาเส้น', 'นมกล่องจืด');
    await first.startSplit(5);
    const panel = first.splitting(5);
    await panel.getByText('หารเท่ากัน', { exact: true }).click();
    await first.button('เพิ่มจำนวน คน').click();
    expect(await panel.innerText()).toMatch(
      /คนที่ 1\s+20\.00\s+คนที่ 2\s+20\.00\s+คนที่ 3\s+19\.50\s+รวม\s+59\.50/,
    );
    await first.button('รับเงินทีละคน 59.50').click();
    await first.button('รับเงิน 59.50').click();
    await first.pauseTaps();
    const due = first.page.getByRole('status', { name: 'ยอดที่ต้องรับ' });
    const person = (name: string) => first.page.getByRole('heading', { name }).waitFor();
    await person('คนที่ 1 จาก 3');
    expect(await due.innerText()).toBe('20.00');
    await first.button('5').click();
    await first.text('ใส่ให้ครบยอดของคนนี้ 20.00').waitFor();
    await first.button('100').click();
    await first.text('เงินทอนคนนี้').waitFor();
    await first.button('รับ 20.00').dblclick();
    await person('คนที่ 2 จาก 3');
    await first.text(/^รับเงินสดแล้ว ทอน/).waitFor();
    await first.text('เหลือทั้งบิล 39.50').waitFor();
    // มีคนมาช่วยจ่ายเพิ่ม
    await first.button('เพิ่มจำนวน คนที่ยังไม่จ่าย').click();
    await person('คนที่ 2 จาก 4');
    expect(await due.innerText()).toBe('14.00');

    await first.page.reload();
    await first.enter();
    await first.text('ยอดที่เหลือ').waitFor();
    await first.pauseTaps();
    await first.button('หารที่เหลือเท่ากัน').click();
    await person('คนที่ 2 จาก 3');
    await first.page.getByText('โอน', { exact: true }).click();
    await first.button('เห็นเงินเข้าแล้ว รับ 20.00').dblclick();
    await person('คนที่ 3 จาก 3');
    await first.pauseTaps();
    expect(await due.innerText()).toBe('19.50');
    await first.button('20').click();
    await first.button('ปิดบิล').click();
    const closed = first.page.getByRole('region', { name: 'ปิดบิลแล้ว' });
    await closed.waitFor();
    expect(await closed.innerText()).toMatch(/เงินทอน\s+0\.50/);
    const [bill, ...others] = await first.orders();
    expect(others).toEqual([]);
    expect(bill?.payments.map(({ amountSatang }) => amountSatang)).toEqual([2000, 2000, 1950]);
    await second.card(5, 'ว่าง').waitFor();
  }, 90_000);

  it('เครื่องรับออเดอร์ไม่มีปุ่มแยกบิล และรอบที่ยังไม่สั่งต้องสั่งก่อน', async () => {
    const [first, phone] = await startTwo({ orderOnly: 2 });
    await phone.order(5, 'โซดา');
    await phone.card(5).click();
    await phone.detail(5).getByRole('button', { name: 'ย้ายโต๊ะ' }).waitFor();
    expect(await phone.button('แยกบิล').count()).toBe(0);
    await first.card(5, 'มีลูกค้า').waitFor();
    await first.pick(5, 'โซดา');
    await first.button('หน้าโต๊ะ').click();
    await first.card(5).click();
    await first.button('สั่งต่อ').waitFor();
    expect(await first.button('แยกบิล').count()).toBe(0);
  }, 60_000);
});

describe('ค่าบริการ', () => {
  const Charged = { serviceChargeBp: 1000 };

  it('บวกในบิลของโต๊ะให้เอง ไม่เปลี่ยนตามเจ้าของหรือเมื่อเปิดแอปใหม่ และบิลหน้าร้านไม่คิด', async () => {
    const first = await Station.start(1, 'ฝน', { ...Charged, registerCount: 1 });
    await first.order(5, 'โซดา', 'ปลาเส้น');
    await first.text('ยอดยังไม่รวมค่าบริการ 10%').waitFor();
    await first.askToPay(5, '22.00');
    await first.button('รับเงิน 24.20').waitFor();
    await first.setServiceCharge(500);
    await first.button('รับเงิน 24.20').waitFor();
    await first.page.reload();
    await first.enter();
    await first.text('ค่าบริการ 10%').waitFor();
    await first.pauseTaps();
    await first.payCash('24.20');
    await first.button('ดูใบเสร็จ').click();
    await first.dialog('ใบเสร็จ').getByText('ค่าบริการ 10%').waitFor();
    await first.dialog('ใบเสร็จ').getByRole('button', { name: 'ปิด', exact: true }).click();
    await first.button('กลับไปหน้าโต๊ะ').click();
    await first.pauseTaps();

    await first.button('ขายหน้าร้าน').click();
    await first.pauseTaps();
    await first.page
      .getByRole('region', { name: 'สินค้า' })
      .getByRole('button', { name: 'โซดา' })
      .click();
    await first.payCash('12.00');
    const [atTable, atCounter] = await first.orders();
    expect(atTable).toMatchObject({ serviceChargeBp: 1000, serviceChargeSatang: 220 });
    expect(atCounter).toMatchObject({ serviceChargeBp: 0, totalSatang: 1200 });
  }, 60_000);

  it('กดไม่คิดได้ทั้งก่อนและหลังลดราคา กดกลับได้ และจำไว้เมื่อเปิดแอปใหม่', async () => {
    const first = await Station.start(1, 'ฝน', { ...Charged, registerCount: 1 });
    await first.order(5, 'ปลาเส้น', 'ปลาเส้น');
    await first.askToPay(5, '20.00');
    await first.button('รับเงิน 22.00').waitFor();
    await first.pauseTaps();
    await first.button('ไม่คิดค่าบริการ 10%').dblclick();
    await first.button('รับเงิน 20.00').waitFor();
    await first.pauseTaps();
    await first.button('กลับมาคิดค่าบริการ 10%').click();
    await first.button('รับเงิน 22.00').waitFor();
    await first.pauseTaps();
    await first.button(/^ส่วนลด/).click();
    await first.dialog('ส่วนลดทั้งบิล').getByRole('button', { name: '5 %' }).click();
    await first.button(/^ลด .* เหลือ 19.00/).click();
    await first.button('รับเงิน 20.90').waitFor();
    await first.pauseTaps();
    await first.button('ไม่คิดค่าบริการ 10%').click();
    await first.button('รับเงิน 19.00').waitFor();
    // ค่าบริการไม่ทำให้ต้องขออนุมัติส่วนลดใหม่
    expect(await first.text('ต้องให้เจ้าของอนุมัติ').count()).toBe(0);
    await first.page.reload();
    await first.enter();
    await first.button('รับเงิน 19.00').waitFor();
    await first.pauseTaps();
    await first.payCash('19.00');
    expect(await first.orders()).toMatchObject([
      { serviceChargeBp: 0, waivedServiceChargeBp: 1000, totalSatang: 1900 },
    ]);
  }, 60_000);

  it('จอเตือนตอนไม่มีเน็ตบอกยอดที่หักส่วนลดค้างไว้แล้ว ตรงกับหน้าคิดเงิน', async () => {
    const [first] = await startTwo(Charged);
    await first.order(5, 'ปลาเส้น', 'ปลาเส้น');
    await first.askToPay(5, '20.00');
    await first.button('รับเงิน 22.00').waitFor();
    await first.pauseTaps();
    await first.button(/^ส่วนลด/).click();
    await first.dialog('ส่วนลดทั้งบิล').getByRole('button', { name: '5 %' }).click();
    await first.button(/^ลด .* เหลือ 19.00/).click();
    await first.button('รับเงิน 20.90').waitFor();
    await first.pauseTaps();
    await first.button('หน้าโต๊ะ').click();
    await first.pauseTaps();
    await first.setOnline(false);
    await first.askToPay(5, '20.00');
    await first.text('ยอด 20.90').waitFor();
    await first.pauseTaps();
    await first.button('ถามแล้ว คิดเงินต่อ').click();
    await first.button('รับเงิน 20.90').waitFor();
    await first.pauseTaps();
    await first.button('หน้าโต๊ะ').click();
    await first.pauseTaps();
    // แยกตามรายการล้างส่วนลดของทั้งโต๊ะ
    await first.startSplit(5);
    await first.choose(5, 'ปลาเส้น');
    await first.button('คิดเงินบิลนี้ 11.00').click();
    await first.text('ยอด 11.00').waitFor();
  }, 60_000);

  it('บันทึกไม่คิดไม่สำเร็จ ยอดไม่เปลี่ยน แล้วลองใหม่ได้', async () => {
    const first = await Station.start(1, 'ฝน', { ...Charged, registerCount: 1 });
    await first.order(5, 'ปลาเส้น');
    await first.askToPay(5, '10.00');
    await first.button('รับเงิน 11.00').waitFor();
    await first.pauseTaps();
    await first.page.evaluate(() => {
      const { put } = IDBObjectStore.prototype;
      Object.assign(globalThis, {
        repairSaving: () => Object.assign(IDBObjectStore.prototype, { put }),
      });
      IDBObjectStore.prototype.put = () => {
        throw new DOMException('', 'QuotaExceededError');
      };
    });
    await first.button('ไม่คิดค่าบริการ 10%').click();
    await first.dialog('ยังไม่ได้เปลี่ยนค่าบริการ').waitFor();
    await first.page.evaluate(() =>
      (globalThis as unknown as { repairSaving(): void }).repairSaving(),
    );
    await first.dialog('ยังไม่ได้เปลี่ยนค่าบริการ').getByRole('button', { name: 'ลองใหม่' }).click();
    await first.button('รับเงิน 10.00').waitFor();
  }, 60_000);

  it('แยกบิลและหารเท่ากันรวมค่าบริการ บิลที่มีสินค้ายกเว้น VAT ไม่คิดและบอกเหตุผล', async () => {
    const [first] = await startTwo(Charged);
    await first.order(5, 'ปลาเส้น', 'ปลาเส้น', 'ปลาเส้น', 'ไข่ไก่ (ฟอง)');
    await first.startSplit(5);
    await first.choose(5, 'ปลาเส้น');
    await first.text('ยอดบนปุ่มรวมค่าบริการ 10% แล้ว').waitFor();
    await first.paySplit('11.00');
    await first.splitNext();
    await first.choose(5, 'ไข่ไก่ (ฟอง)');
    await first.button('คิดเงินบิลนี้ 5.00').click();
    await first.text('ไม่คิดค่าบริการ 10% เพราะบิลนี้มีสินค้ายกเว้น VAT').waitFor();
    expect(await first.button('ไม่คิดค่าบริการ 10%').count()).toBe(0);
    await first.pauseTaps();
    await first.payCash('5.00');
    await first.pauseTaps();
    await first.splitNext();
    const panel = first.splitting(5);
    await panel.getByText('หารเท่ากัน', { exact: true }).click();
    expect(await panel.innerText()).toMatch(/คนที่ 1\s+11\.00\s+คนที่ 2\s+11\.00\s+รวม\s+22\.00/);
    await first.button('รับเงินทีละคน 22.00').click();
    await first.button('ไม่คิดค่าบริการ 10%').waitFor();
    await first.pauseTaps();
    await first.button('รับเงิน 22.00').click();
    await first.pauseTaps();
    for (const label of ['รับ 11.00', 'ปิดบิล']) {
      await first.button('พอดี').click();
      await first.button(label).click();
      await first.pauseTaps();
      // รับเงินบางส่วนแล้ว ค่าบริการเปลี่ยนไม่ได้ แม้หน้าอื่นที่เปิดค้างสั่งมา
      if (label === 'รับ 11.00') {
        expect(await first.button('ไม่คิดค่าบริการ 10%').count()).toBe(0);
        const waive = `const table = await database.readState('cartTable');
          return sync.waiveServiceCharge(database, table, true).then(() => '', (e) => e.code);`;
        expect(await first.run(waive)).toBe('cart_has_payments');
      }
    }
    await first.page.getByRole('region', { name: 'ปิดบิลแล้ว' }).waitFor();
    const bills = await first.orders();
    expect(bills.map(({ totalSatang }) => totalSatang)).toEqual([1100, 500, 2200]);
    expect(bills[1]).not.toHaveProperty('waivedServiceChargeBp');
    expect(bills[2]?.payments.map(({ amountSatang }) => amountSatang)).toEqual([1100, 1100]);
  }, 90_000);

  it('สองเครื่องที่ไม่มีเน็ตแยกจ่ายของเหมือนกันจากคนละรอบ โต๊ะว่างในทุกเครื่อง', async () => {
    const [first, second] = await startTwo(Charged);
    await first.order(5, 'โซดา');
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า\\s*24.00').waitFor();
    for (const station of [first, second]) await station.setOnline(false);
    for (const station of [first, second]) {
      await station.startSplit(5);
      await station.choose(5, 'โซดา');
      await station.button('คิดเงินบิลนี้ 13.20').click();
      await station.text('ยอด 13.20').waitFor();
      await station.pauseTaps();
      await station.button('ถามแล้ว คิดเงินต่อ').click();
      await station.button('รับเงิน 13.20').waitFor();
      await station.pauseTaps();
      await station.payCash('13.20');
      await station.pauseTaps();
      await station.button('กลับไปหน้าโต๊ะ').click();
    }
    for (const station of [first, second]) await station.setOnline(true);
    for (const station of [first, second]) await station.card(5, 'ว่าง').waitFor();
    expect(tickets.left('5')).toEqual([]);
    expect(new Set(tickets.settlements.map(({ itemId }) => itemId)).size).toBe(2);
  }, 90_000);

  it('แยกจ่ายจนเหลือแต่ของ 0 บาท จอบอกว่าโต๊ะยังไม่ว่าง แล้วปิดด้วยบิล 0 บาทได้', async () => {
    const options = { ...Charged, registerCount: 1, freeProduct: 'ทิชชูม้วน' };
    const first = await Station.start(1, 'ฝน', options);
    await first.order(5, 'โซดา', 'ทิชชูม้วน', 'ทิชชูม้วน');
    await first.startSplit(5);
    await first.choose(5, 'โซดา');
    await first.paySplit('13.20');
    await first.text('เหลือของราคา 0 บาท 2 รายการ').waitFor();
    await expectEverySize(first, 'free-left');
    await first.pauseTaps();
    await first.splitNext();
    await first.choose(5, 'ทิชชูม้วน', 'ทิชชูม้วน');
    await first.button('คิดเงินบิลนี้ 0.00').click();
    await first.button('รับเงิน 0.00').click();
    await first.pauseTaps();
    await first.button('ปิดบิล').click();
    await first.page.getByRole('region', { name: 'ปิดบิลแล้ว' }).waitFor();
    expect(await first.text('โต๊ะยังไม่ว่าง').count()).toBe(0);
    await first.pauseTaps();
    await first.button('กลับไปหน้าโต๊ะ').click();
    await first.card(5, 'ว่าง').waitFor();
    expect((await first.orders()).map(({ totalSatang }) => totalSatang)).toEqual([1320, 0]);
  }, 90_000);

  it('หน้าที่มีค่าบริการไม่ล้นจอและเข้าถึงได้', async () => {
    const [first] = await startTwo(Charged);
    await first.order(5, 'โซดา', 'ปลาเส้น', 'ไข่ไก่ (ฟอง)');
    await expectEverySize(first, 'charge-board');
    await first.startSplit(5);
    await first.choose(5, 'โซดา');
    await expectEverySize(first, 'charge-split');
    await first.pauseTaps();
    await first.button('คิดเงินบิลนี้ 13.20').click();
    await first.button('รับเงิน 13.20').waitFor();
    await expectEverySize(first, 'charge-pay');
    await first.pauseTaps();
    await first.button('ไม่คิดค่าบริการ 10%').click();
    await first.button('รับเงิน 12.00').waitFor();
    await expectEverySize(first, 'charge-waived');
    await first.pauseTaps();
    await first.button('กลับมาคิดค่าบริการ 10%').click();
    await first.button('รับเงิน 13.20').click();
    await expectEverySize(first, 'charge-payment');
    await first.pauseTaps();
    await first.button('กลับไปที่บิล').click();
    await first.button('หน้าโต๊ะ').click();
    await first.pauseTaps();
    await first.startSplit(5);
    await first.choose(5, 'ไข่ไก่ (ฟอง)');
    await first.button('คิดเงินบิลนี้ 5.00').click();
    await first.text('เพราะบิลนี้มีสินค้ายกเว้น VAT').waitFor();
    await expectEverySize(first, 'charge-exempt');
  }, 120_000);
});

describe('ปิดกะขณะมีโต๊ะเปิด', () => {
  const shiftHeading = (station: Station, name: string) =>
    station.page.getByRole('heading', { name, exact: true });

  it('จุดอื่นรับเงินได้ เห็นคำเตือนแล้วปิดได้ และจุดอื่นคิดเงินต่อ', async () => {
    const [first, second] = await startTwo({ hasRealShift: true });
    await first.order(5, 'โซดา', 'ปลาเส้น');
    await first.order(1, 'โซดา');
    await second.card(5, 'มีลูกค้า\\s*22.00').waitFor();
    await first.goTo('กะ');
    await shiftHeading(first, 'ยังมีโต๊ะเปิดอยู่ 2 โต๊ะ').waitFor();
    const text = await first.page.getByRole('main').innerText();
    expect(text).toMatch(/โต๊ะ 5\s+22\.00/);
    expect(text).toMatch(/โต๊ะ 1\s+12\.00/);
    expect(text).toContain('จุด 2 คิดเงินโต๊ะเหล่านี้ต่อ เงินจะเข้าลิ้นชักของ จุด 2');
    expect(text).not.toContain('ยังไม่ส่ง');
    await first.button('นับเงินต่อ').click();
    await first.pauseTaps();
    await first.closeShift({ 'ธนบัตร 1,000': 1 });
    await second.startPaying(5, '22.00');
    await second.payCash('22.00');
    await expect.poll(() => tickets.left('5')).toEqual([]);
    expect(tickets.left('1')).toEqual(['โซดา 1']);
  });

  it('รอบที่ยังไม่สั่งต้องจบก่อน และบอกเมื่อรายการยังไม่ส่ง', async () => {
    const first = await Station.start(1, 'ฝน');
    await first.setOnline(false);
    await first.order(1, 'โซดา');
    await first.pick(5, 'โซดา');
    await first.button('หน้าโต๊ะ').click();
    await first.card(5, 'ยังไม่สั่ง').waitFor();
    await first.goTo('กะ');
    await first.text('มีโต๊ะที่ยังไม่ได้กดสั่ง 1 โต๊ะ').waitFor();
    expect(await first.button('นับเงินต่อ').count()).toBe(0);
    await first.button('ไปหน้าขาย').click();
    await first.pick(5);
    await first.send(5);
    await first.goTo('กะ');
    await first.text(/มีรายการที่ยังไม่ส่ง/).waitFor();
    await first.button('กลับไปที่โต๊ะ').click();
    await first.board().waitFor();
  });

  it('จุดอื่นรับออเดอร์อย่างเดียว ยังปิดไม่ได้จนคิดเงินครบ', async () => {
    const first = await Station.start(1, 'ฝน', { orderOnly: 2 });
    await first.order(5, 'โซดา');
    await first.goTo('กะ');
    await first.text('มีโต๊ะที่ยังไม่คิดเงิน 1 โต๊ะ').waitFor();
    expect(await first.button('นับเงินต่อ').count()).toBe(0);
    const closing = `return sync.confirmCount(database, {
      id: crypto.randomUUID(), shiftId: (await sync.readShift(database)).id, countedSatang: 0,
    }).then(() => 'นับได้', ({ code }) => code);`;
    expect(await first.run(closing)).toBe('bills_left');
  });
});

it('คำขอเลิกจองที่ไปถึงช้าไม่เลิกการจองครั้งใหม่ของเครื่องเดิม', async () => {
  const first = await Station.start(1, 'ฝน');
  await first.order(5, 'โซดา');
  await first.startPaying(5, '12.00');
  const [releasing] = await Promise.all([
    first.page.waitForRequest((request) => request.method() === 'DELETE'),
    first.button('หน้าโต๊ะ').click(),
  ]);
  await expect.poll(() => tickets.claims).toEqual(['5 จุด 1', '5 เลิก']);
  await first.pauseTaps();
  await first.startPaying(5, '12.00');
  await first.page.evaluate((url) => fetch(url, { method: 'DELETE' }), releasing.url());
  expect(tickets.claims).toEqual(['5 จุด 1', '5 เลิก', '5 จุด 1']);
});

it('คำตอบเก่าที่มาทีหลังไม่ทำให้โต๊ะที่ปิดบิลแล้วเปิดกลับมา', async () => {
  const [first] = await startTwo();
  await first.order(5, 'โซดา');
  await first.startPaying(5, '12.00');
  const { promise: until, resolve: answer } = Promise.withResolvers<void>();
  first.api.slowReply = { to: 'GET /v1/tickets', until };
  const polls = tickets.polls;
  await expect.poll(() => tickets.polls, { timeout: 8000 }).toBeGreaterThan(polls);
  await first.payCash('12.00');
  await first.button('กลับไปหน้าโต๊ะ').click();
  await first.card(5, 'ว่าง').waitFor();
  answer();
  first.api.slowReply = null;
  for (let check = 0; check < 10; check += 1) {
    expect(await first.card(5, 'ว่าง').count()).toBe(1);
    await first.page.waitForTimeout(100);
  }
});

it('ปิดจอแล้วหยุดถาม หน้าอื่นถามห่างขึ้น ร้านที่ไม่ใช้โต๊ะไม่ถามเลย', async () => {
  const station = await Station.start(1, 'ฝน');
  const pollsIn = async (ms: number) => {
    const before = tickets.polls;
    await station.page.waitForTimeout(ms);
    return tickets.polls - before;
  };
  expect(await pollsIn(7000)).toBeGreaterThanOrEqual(2);
  await station.page
    .getByRole('navigation')
    .getByRole('button', { name: 'บิล', exact: true })
    .click();
  await station.page.waitForTimeout(3500);
  expect(await pollsIn(7000)).toBe(0);
  await station.page.getByRole('navigation').getByRole('button', { name: 'ขาย' }).click();
  await station.board().waitFor();
  await station.page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  });
  await station.page.waitForTimeout(500);
  expect(await pollsIn(7000)).toBe(0);
}, 60_000);

it('โต๊ะที่เปิดค้างก่อนอัปเดตแอปขึ้นเซิร์ฟเวอร์เองครั้งเดียว เฉพาะจำนวนที่เหลือ', async () => {
  const station = await Station.start(1, 'ฝน');
  await station.setOnline(false);
  await station.order(5, 'โซดา', 'โซดา', 'ปลาเส้น');
  await station.order(5, 'โซดา');
  await station.card(5).click();
  await station.button('ยกเลิก โซดา รอบที่ 1').click();
  await station.page.getByRole('dialog').getByText('สั่งผิด').click();
  await station.button('ยืนยันยกเลิกรายการ').click();
  await station.card(5, 'มีลูกค้า\\s*34.00').waitFor();
  // ย้อนฐานเป็นโครงรุ่น 4 ที่ยังไม่มีงานของโต๊ะ เหมือนเครื่องที่ใช้แอปรุ่นก่อน
  await station.run(`
    const rows = {};
    for (const table of database.tables) rows[table.name] = await table.toArray();
    const isTicket = ({ type }) => type.startsWith('ticket.');
    rows.operations = rows.operations.filter((row) => !isTicket(row));
    rows.ticketItems = rows.ticketItems.map(({ line: { trackStock, ...line }, ...row }) => ({ ...row, line }));
    delete rows.ticketSettlements;
    const { name } = database;
    const schema = Object.fromEntries(database.tables.map(({ name, schema }) => [name, schema]));
    database.close();
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = resolve;
      request.onerror = reject;
    });
    await new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 40);
      request.onerror = reject;
      request.onupgradeneeded = () => {
        for (const [table, values] of Object.entries(rows)) {
          const { primKey, indexes } = schema[table];
          const store = request.result.createObjectStore(table, { keyPath: primKey.keyPath });
          for (const index of indexes) {
            if (index.name === '[type+pendingSeq]') continue;
            store.createIndex(index.name, index.keyPath, { unique: index.unique });
          }
          for (const value of values) store.put(value);
        }
      };
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
    });`);
  await station.setOnline(true);
  await station.page.reload();
  await station.enter();
  await station.card(5, 'มีลูกค้า\\s*34.00').waitFor();
  await expect.poll(() => tickets.left('5').toSorted()).toEqual(['ปลาเส้น 1', 'โซดา 1', 'โซดา 1']);
  const sent = [...station.api.received.values()].filter(({ type }) => type === 'ticket.order');
  expect(sent.map(({ payload }) => ticketOrderSchema.parse(payload).items.length)).toEqual([2, 1]);
  await station.page.reload();
  await station.enter();
  await station.card(5, 'มีลูกค้า\\s*34.00').waitFor();
  expect(await station.pending()).toEqual([]);
  expect(tickets.items.size).toBe(3);
  await station.startPaying(5, '34.00');
  await station.payCash('34.00');
  await expect.poll(() => tickets.left('5')).toEqual([]);
}, 60_000);

describe('สั่งด้วยมือเดียวบนมือถือ', () => {
  const startPhone = async (options: StationOptions = {}) => {
    const phone = await Station.start(2, 'บอย', { orderOnly: 2, width: 390, ...options });
    const menu = phone.page.getByRole('region', { name: 'สินค้า' });
    const row = (name: string) => menu.getByRole('listitem').filter({ hasText: name });
    const pick = (name: string) => row(name).getByRole('button').first();
    const less = (name: string) => phone.button(`ลด ${name}`);
    const count = (name: string, quantity: number) =>
      pick(name).filter({ hasText: new RegExp(`ในรอบนี้ ${quantity}$`) });
    const start = async (n: number) => {
      await phone.card(n).click();
      await menu.waitFor();
      await phone.pauseTaps();
    };
    return { phone, page: phone.page, menu, row, pick, less, count, start };
  };
  const round = /^ดูรอบนี้/;
  const send = /^สั่งเข้าโต๊ะ 5/;

  it('ปุ่มที่ใช้ทุกรอบอยู่ครึ่งล่าง เห็นอย่างน้อย 7 เมนู และหัวร้านถูกซ่อน', async () => {
    const { phone, page, menu, start, pick } = await startPhone();
    await start(5);
    expect(await phone.button('เปลี่ยนคนขาย').count()).toBe(0);
    await phone.button('ส่งครบแล้ว').waitFor();
    const expectLow = async (...names: (string | RegExp)[]) => {
      const { height } = page.viewportSize() ?? { height: 0 };
      for (const name of names) {
        const box = await phone.button(name).boundingBox();
        if (!box) throw new Error(`ไม่เห็นปุ่ม ${name}`);
        expect(box.y + box.height / 2, String(name)).toBeGreaterThan(height / 2);
        expect(box.y + box.height, String(name)).toBeLessThanOrEqual(height);
        expect(Math.min(box.width, box.height), String(name)).toBeGreaterThanOrEqual(48);
      }
    };
    for (const size of [
      { width: 360, height: 640 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(size);
      await expectLow('ทั้งหมด', 'ค้นหาสินค้า', 'หน้าโต๊ะ', round);
    }
    await page.setViewportSize({ width: 390, height: 760 });
    const list = await menu.locator('[class*="menuScroll"]').boundingBox();
    const rows = await menu.getByRole('listitem').all();
    const boxes = await Promise.all(rows.map((item) => item.boundingBox()));
    const bottom = (list?.y ?? 0) + (list?.height ?? 0);
    expect(
      boxes.filter((box) => box && box.y + box.height <= bottom).length,
    ).toBeGreaterThanOrEqual(7);

    await pick('โซดา').click();
    await phone.button(round).click();
    for (const size of [
      { width: 390, height: 844 },
      { width: 360, height: 640 },
    ]) {
      await page.setViewportSize(size);
      await expectLow('เพิ่มเมนู', send);
    }
    await phone.pauseTaps();
    await phone.send(5);
    await phone.card(5).click();
    await expectLow('ทุกโต๊ะ', 'สั่งเพิ่ม');
    const cancel = await phone.button('ยกเลิกทั้งโต๊ะ').boundingBox();
    expect(cancel?.y).toBeLessThan(320);
  });

  it('สามเมนูจบใน 6 แตะ แล้วจุดรับเงินเห็น', async () => {
    const { phone, pick } = await startPhone();
    await phone.card(5).click();
    await phone.pauseTaps();
    for (const name of ['โซดา', 'ปลาเส้น', 'ชาเขียวขวด']) await pick(name).click();
    await phone.button(round).click();
    await phone.pauseTaps();
    await phone.button(send).click();
    await phone.card(5, 'มีลูกค้า').waitFor();
    await expect.poll(() => tickets.left('5').length).toBe(3);
  });

  it('ลดจากแถวเมนู ลดจนหมดแล้วย้อนกลับได้', async () => {
    const { phone, start, pick, less, count } = await startPhone();
    await start(5);
    await pick('โซดา').click({ clickCount: 3 });
    await count('โซดา', 3).waitFor();
    await phone.pauseTaps();
    await less('โซดา').click();
    await count('โซดา', 2).waitFor();
    await less('โซดา').dblclick();
    await phone.button(/^ดูรอบนี้ 0/).waitFor();
    await phone.button('ย้อนกลับ').click();
    await count('โซดา', 1).waitFor();
  });

  it('แตะรัวทุกจุดของแถวนับเป็นเพิ่มทุกครั้ง ลดจนหมดแล้วแตะต่อไม่ใส่กลับ และแถวไม่ขยับ', async () => {
    const { phone, page, start, row, pick, less, count } = await startPhone({ width: 360 });
    await start(5);
    const before = await row('โซดา').boundingBox();
    if (!before) throw new Error('ไม่เห็นเมนู');
    // ตรงที่ปุ่ม − จะโผล่ แล้วกลางแถว แล้วตรงจำนวน
    let total = 0;
    for (const x of [before.width - 64, before.width / 2, before.width - 20]) {
      for (let tap = 0; tap < 5; tap += 1) {
        await page.mouse.click(before.x + x, before.y + before.height / 2);
      }
      total += 5;
      await count('โซดา', total).waitFor();
    }
    expect(await row('โซดา').boundingBox()).toEqual(before);
    await phone.pauseTaps();
    const minus = await less('โซดา').boundingBox();
    if (!minus) throw new Error('ไม่เห็นปุ่มลด');
    for (let tap = 0; tap < total + 4; tap += 1) {
      await page.mouse.click(minus.x + 24, minus.y + 24);
    }
    await phone.button(/^ดูรอบนี้ 0/).waitFor();
    await phone.pauseTaps();
    await pick('โซดา').click();
    await count('โซดา', 1).waitFor();
  });

  it('แตะปุ่มหลักรัว ๆ ได้ผลครั้งเดียว', async () => {
    const { phone, start, pick } = await startPhone();
    await start(5);
    await pick('โซดา').click();
    await phone.button(round).click({ clickCount: 4 });
    await phone.text('ทวนก่อนสั่ง').waitFor();
    await phone.pauseTaps();
    await phone.button(send).click({ clickCount: 4 });
    await phone.card(5, 'มีลูกค้า').waitFor();
    await expect.poll(() => tickets.left('5')).toEqual(['โซดา 1']);
  });

  it('เมนูที่สั่งหลายแบบพาไปเลือกแถวเอง', async () => {
    const { phone, page, start, row, count } = await startPhone({ scenario: 'cafe' });
    await start(5);
    const item = page.getByRole('listitem').filter({ hasText: /เลือก/ }).first();
    const name = (await item.locator('[class*="menuName"]').innerText()).trim();
    const add = async (change: boolean) => {
      await row(name).first().getByRole('button').first().click();
      const dialog = phone.dialog(name);
      await dialog.waitFor();
      if (change) await dialog.locator('fieldset button[aria-pressed="false"]').first().click();
      await dialog.getByRole('button', { name: /^ใส่บิล/ }).click();
      await dialog.waitFor({ state: 'hidden' });
      await phone.pauseTaps();
    };
    await add(false);
    await phone.button(`ลด ${name}`).waitFor();
    await add(true);
    await count(name, 2).waitFor();
    await row(name).getByText('หลายแบบ').waitFor();
    await phone.button(`เลือก ${name} ที่จะลด`).click({ clickCount: 3 });
    await phone.text('ทวนก่อนสั่ง').waitFor();
    const lines = page.getByRole('region', { name: 'บิล' }).getByRole('listitem');
    expect(await lines.count()).toBe(2);
  });

  it('ค้นหาเหนือแป้นพิมพ์ แล้วปิดกลับไปหมวดเดิม', async () => {
    const { phone, page, menu, start, pick } = await startPhone();
    await start(5);
    await phone.button('ขนม').click();
    const names = await menu.getByRole('listitem').allInnerTexts();
    await phone.button('ค้นหาสินค้า').click();
    const field = page.getByRole('textbox', { name: 'ค้นหาสินค้า' });
    await expect.poll(() => field.evaluate((node) => node === document.activeElement)).toBe(true);
    // Chromium ที่ใช้ทดสอบไม่มีแป้นพิมพ์ จึงบอกขนาดส่วนที่เห็นแทน
    await page.evaluate(() => {
      const viewport = window.visualViewport;
      if (!viewport) throw new Error('ไม่มี visualViewport');
      Object.defineProperty(viewport, 'height', { configurable: true, value: 440 });
      viewport.dispatchEvent(new Event('resize'));
    });
    await field.fill('โซดา');
    await expect.poll(() => menu.getByRole('listitem').count()).toBe(1);
    for (const target of [field, phone.button(round), pick('โซดา')]) {
      const box = await target.boundingBox();
      expect((box?.y ?? 999) + (box?.height ?? 0)).toBeLessThanOrEqual(440);
    }
    await pick('โซดา').click();
    await phone.button('ปิดค้นหา').click();
    const opener = phone.button('ค้นหาสินค้า');
    await expect.poll(() => opener.evaluate((node) => node === document.activeElement)).toBe(true);
    await expect.poll(() => menu.getByRole('listitem').allInnerTexts()).toEqual(names);
    expect(await phone.button('ขนม').getAttribute('aria-pressed')).toBe('true');
    await phone.button(/^ดูรอบนี้ 1/).waitFor();
  });

  it('ไม่มีเน็ตยังสั่งได้ แถบบนบอกว่ารอส่ง และรอบที่ไม่สั่งอยู่กับโต๊ะ', async () => {
    const { phone, start, pick, count } = await startPhone();
    await phone.setOnline(false);
    await start(5);
    await pick('โซดา').click();
    await phone.button('หน้าโต๊ะ').click();
    await phone.card(5, 'ยังไม่สั่ง').click();
    await phone.pauseTaps();
    await phone.button('สั่งต่อ').click();
    await count('โซดา', 1).waitFor();
    await phone.pauseTaps();
    await phone.button(round).click();
    await phone.pauseTaps();
    await phone.button(send).click();
    await phone.card(5).click();
    await phone.button(/ออฟไลน์ รอส่ง 1 รายการ/).waitFor();
  });

  it('คำเตือนเน็ต ค่าสมาชิก และเก็บลงเครื่องไม่ได้ ยังเห็นโดยปุ่มหลักไม่หลุดจอ', async () => {
    const { phone, page, start, pick } = await startPhone({ width: 360 });
    const { shopData } = phone.api;
    if (!shopData) throw new Error('ยังไม่มีข้อมูลร้าน');
    // หมดอายุแล้ว 2 วัน ยังขายต่อได้ คนขายจึงเห็นด้วย
    const paidUntil = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const entitlement = { plan: 'month' as const, paidUntil, graceDays: 7 };
    phone.api.membership.entitlement = entitlement;
    phone.api.shopData = { ...shopData, context: { ...shopData.context, entitlement } };
    await phone.run('await sync.syncNow();');
    await page.setViewportSize({ width: 360, height: 640 });
    const expectOnScreen = async (text: string) => {
      for (const target of [phone.text(text), phone.button(round)]) {
        await target.waitFor();
        const box = await target.boundingBox();
        expect(box?.y, text).toBeGreaterThanOrEqual(0);
        expect((box?.y ?? 999) + (box?.height ?? 0), text).toBeLessThanOrEqual(640);
      }
    };
    await start(5);
    await expectOnScreen('ค่าสมาชิกหมดอายุแล้ว');
    await phone.setOnline(false);
    await phone.run(`const record = await database.readState('sync');
      await database.writeState('sync', { ...record, offlineMs: ${11 * 86_400_000} });`);
    await expectOnScreen('ไม่ได้ต่อเน็ตมา 11 วัน');
    await page.evaluate(() => {
      IDBObjectStore.prototype.put = () => {
        throw new DOMException('เต็ม', 'QuotaExceededError');
      };
    });
    await pick('โซดา').click();
    await expectOnScreen('ถ้าปิดแอปตอนนี้รายการจะหาย');
    await page.screenshot({ path: 'test-results/ui/shared-tables-one-hand-warnings.png' });
  });

  it('กด Tab แล้วโฟกัสไล่จากบนลงล่างตามที่เห็น', async () => {
    const { phone, page, start, pick } = await startPhone();
    const expectInOrder = async () => {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const count = await page.getByRole('button').filter({ visible: true }).count();
      const seen: { x: number; y: number }[] = [];
      for (let step = 0; step < count; step += 1) {
        await page.keyboard.press('Tab');
        const place = await page.evaluate(() => {
          const node = document.activeElement;
          if (!node || node === document.body) return null;
          // รายการเมนูและแถบหมวดเลื่อนตามโฟกัส จึงใช้ตำแหน่งของกรอบแทน
          const list = node.closest('[class*="menuScroll"], [class*="categories"]');
          const box = (list ?? node).getBoundingClientRect();
          return { x: list ? 0 : box.x, y: box.y + box.height / 2 };
        });
        if (!place) break;
        seen.push(place);
      }
      expect(seen.length).toBeGreaterThan(3);
      const sorted = [...seen].sort((a, b) => (Math.abs(a.y - b.y) > 24 ? a.y - b.y : a.x - b.x));
      expect(seen).toEqual(sorted);
    };
    await start(5);
    await pick('โซดา').click();
    await expectInOrder();
    await phone.button(round).click();
    await phone.text('ทวนก่อนสั่ง').waitFor();
    await expectInOrder();
  });

  it('เครื่องที่รับเงินได้ใช้หน้าสั่งเดียวกัน ส่วนขายหน้าร้านและจอ 600 px เหมือนเดิม', async () => {
    const { phone, page, start, menu } = await startPhone({ orderOnly: 0 });
    await start(5);
    await phone.button(round).waitFor();
    await page.setViewportSize({ width: 600, height: 800 });
    await phone.button(/^ดูบิล 0 รายการ/).waitFor();
    expect(await menu.getByRole('listitem').count()).toBe(0);
    await page.setViewportSize({ width: 390, height: 800 });
    await phone.button('หน้าโต๊ะ').click();
    await phone.pauseTaps();
    await phone.button('ขายหน้าร้าน').click();
    await phone.button(/^ดูบิล 0 รายการ/).waitFor();
    await phone.button('เปลี่ยนคนขาย').waitFor();
  });

  it('ไม่ล้นจอและเข้าถึงได้ ทั้งตัวหนังสือปกติและใหญ่', async () => {
    const { phone, start, pick } = await startPhone({ tableCount: 12 });
    const everySize = (name: string) => expectEverySize(phone, name, [360, 599]);
    await start(5);
    await pick('โซดา').click();
    await everySize('one-hand-menu');
    await phone.button('ค้นหาสินค้า').click();
    await everySize('one-hand-search');
    await phone.button(round).click();
    await everySize('one-hand-round');
    await phone.pauseTaps();
    await phone.button(send).click();
    await phone.card(5, 'มีลูกค้า').waitFor();
    await everySize('one-hand-tables');
    await phone.card(5).click();
    await everySize('one-hand-ticket');
  }, 60_000);
});

/** ปกติจอ 360, 600 และ 1280 px ทั้งตัวหนังสือปกติและใหญ่ */
async function expectEverySize({ page }: Station, name: string, widths = [360, 600, 1280]) {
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

it('หน้าของเครื่องรับออเดอร์และปิดกะไม่ล้นจอและเข้าถึงได้', async () => {
  const [first, phone] = await startTwo({ orderOnly: 2 });
  await phone.order(5, 'โซดา', 'ปลาเส้น');
  await phone.order(1, 'โซดา');
  await expectEverySize(phone, 'order-only');
  await phone.card(5).click();
  await expectEverySize(phone, 'order-only-ticket');
  await first.setTakesPayment(2, true);
  await first.card(5, 'มีลูกค้า').waitFor();
  await first.goTo('กะ');
  await first.button('นับเงินต่อ').waitFor();
  await expectEverySize(first, 'close-shift');
}, 60_000);

it('หน้าใหม่ไม่ล้นจอและเข้าถึงได้ ทั้งตัวหนังสือปกติและใหญ่', async () => {
  const [first, second] = await startTwo();
  const everySize = (name: string) => expectEverySize(first, name);
  await first.order(5, 'โซดา', 'ปลาเส้น');
  await first.order(1, 'โซดา');
  await second.order(5, 'โซดา');
  await second.startPaying(1, '12.00');
  await first.card(1, 'กำลังคิดเงิน').waitFor();
  await everySize('board');
  await first.card(1).click();
  await first.text('กำลังคิดเงินที่ จุด 2').waitFor();
  await everySize('claimed');
  await first.button('คิดเงินที่เครื่องนี้แทน').click();
  await first.button('รับเงิน 12.00').waitFor();
  await second.dialog('จุด 1 คิดเงินแทนแล้ว').waitFor();
  await second.dialog('จุด 1 คิดเงินแทนแล้ว').getByRole('button', { name: 'กลับไปที่โต๊ะ' }).click();
  await second.pauseTaps();
  await second.card(1).click();
  await second.button('คิดเงินที่เครื่องนี้แทน').click();
  await first.dialog('จุด 2 คิดเงินแทนแล้ว').waitFor();
  await everySize('taken');
  await first.dialog('จุด 2 คิดเงินแทนแล้ว').getByRole('button', { name: 'กลับไปที่โต๊ะ' }).click();
  await first.setOnline(false);
  await first.pauseTaps();
  await first.order(5, 'โซดา');
  await first.text(/ไม่มีเน็ต โต๊ะของเครื่องอื่น/).waitFor();
  await everySize('offline');
  await first.card(5).click();
  await everySize('waiting');
  await first.button(/^คิดเงิน/).click();
  await first.button('ถามแล้ว คิดเงินต่อ').waitFor();
  await everySize('unchecked');
}, 120_000);

it('หน้าย้ายและรวมโต๊ะไม่ล้นจอและเข้าถึงได้', async () => {
  const [first, second] = await startTwo();
  await first.order(5, 'โซดา', 'ปลาเส้น');
  await first.order(1, 'โซดา');
  await second.order(2, 'โซดา');
  await second.startPaying(2, '12.00');
  await first.card(2, 'กำลังคิดเงิน').waitFor();
  await first.card(5).click();
  await first.pauseTaps();
  await first.button('ย้ายโต๊ะ').click();
  await expectEverySize(first, 'move-pick');
  await first.destination(5, 3).click();
  await expectEverySize(first, 'move-free');
  await first.pauseTaps();
  await first.button('เลือกโต๊ะอื่น').click();
  await first.pauseTaps();
  await first.destination(5, 1).click();
  await expectEverySize(first, 'move-merge');
  await first.pauseTaps();
  await first.button('รวมเข้าโต๊ะ 1').click();
  await first.detail(1).getByText('จากโต๊ะ 5').waitFor();
  await expectEverySize(first, 'merged');
}, 120_000);

it('หน้าแยกบิลไม่ล้นจอและเข้าถึงได้', async () => {
  const [first] = await startTwo();
  await first.order(5, 'โซดา', 'โซดา', 'ปลาเส้น');
  await first.order(1, 'นมกล่องจืด');
  await first.merge(5, 1);
  await first.startSplit(1);
  await first.choose(1, 'โซดา');
  await expectEverySize(first, 'split-items');
  await first.paySplit('12.00');
  await expectEverySize(first, 'split-closed');
  await first.splitNext();
  await first.splitting(1).getByText('หารเท่ากัน', { exact: true }).click();
  await first.button('เพิ่มจำนวน คน').click();
  await expectEverySize(first, 'split-people');
  await first.pauseTaps();
  await first.button('รับเงินทีละคน 35.50').click();
  await first.button('รับเงิน 35.50').click();
  await first.pauseTaps();
  await first.button('50').click();
  await first.button('รับ 12.00').click();
  await first.page.getByRole('heading', { name: 'คนที่ 2 จาก 3' }).waitFor();
  await expectEverySize(first, 'split-payment');
}, 120_000);
