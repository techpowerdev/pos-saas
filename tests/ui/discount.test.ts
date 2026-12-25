import type { BrowserContext, Locator, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeApi, pairingCode } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';

const CASHIER_PIN = '7316';
const OWNER_PIN = '482915';
const OWNER_ID = '00000000-0000-4000-8000-000000000011';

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
  api.staff.push({
    id: '00000000-0000-4000-8000-000000000012',
    name: 'ฝน',
    role: 'cashier',
    pin: CASHIER_PIN,
  });
  context = await web.browser.newContext({
    viewport: { width: 1280, height: 800 },
    reducedMotion: 'reduce',
  });
  context.setDefaultTimeout(10_000);
  await api.attach(context);
  await openPage();
});
afterEach(async () => {
  await context.close();
  expect(pageErrors).toEqual([]);
});

async function openPage() {
  await page?.close();
  page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error));
}
const button = (name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const tile = (name: string) =>
  page.getByRole('region', { name: 'สินค้า' }).getByRole('button', { name });
const bill = () => page.getByRole('region', { name: 'บิล' });
const pay = (total: string) => button(`รับเงิน ${total}`);
const discountDialog = () => page.getByRole('dialog', { name: /^(ส่วนลดทั้งบิล|ลดราคา)/ });
const pinDialog = () => page.getByRole('dialog', { name: 'ให้เจ้าของใส่ PIN' });
const paymentPage = () => page.getByRole('region', { name: 'รับเงิน', exact: true });
const missing = () => page.getByText('ต้องให้เจ้าของอนุมัติส่วนลดก่อนรับเงิน');
/** ชุดทดสอบแตะเร็วกว่าคน การแตะที่เดิมทันทีหลังหน้าต่างปิดจึงถูกนับเป็นการแตะซ้ำ */
const pauseTaps = () => page.waitForTimeout(500);

async function typePin(pin: string) {
  for (const digit of pin) await button(digit).click();
}
async function typeOwnerPin(pin = OWNER_PIN) {
  for (const digit of pin)
    await pinDialog().getByRole('button', { name: digit, exact: true }).click();
}
/** ใช้ข้อความ เพราะ Vitest แปลงคำสั่ง import ในฟังก์ชันให้เบราว์เซอร์อ่านไม่ได้ */
function run<T>(code: string): Promise<T> {
  return page.evaluate(`(async () => {
    const { deviceStore } = await import('/src/account/device-store.ts');
    const sync = await import('/src/sync/index.ts');
    const data = await import('/src/storage-test-data.ts');
    const { shopData, skipOpenShift } = await import('/src/sale-test-data.ts');
    const database = await deviceStore.database();
    ${code}
  })()`);
}
const savedCart = () =>
  run<{ lines: unknown[]; discount: unknown; approval: { approvedBy: string } | null }>(
    'return sync.readCart(database);',
  );
const setOnline = async (online: boolean) => {
  api.online = online;
  await context.setOffline(!online);
};
async function enter(person: 'ฝน' | 'เจ้าของสมมติ') {
  await button(new RegExp(`^${person}`)).click();
  await typePin(person === 'ฝน' ? CASHIER_PIN : OWNER_PIN);
  if (person !== 'ฝน') await button('ขาย').click();
  await page.getByRole('textbox', { name: 'ค้นหาสินค้า' }).waitFor();
}
async function openSale(person: 'ฝน' | 'เจ้าของสมมติ' = 'ฝน') {
  await page.goto(web.origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await page.getByLabel('รหัสจับคู่ 8 หลัก', { exact: true }).fill(pairingCode);
  await button('จับคู่เครื่อง').click();
  await button(/^ฝน/).waitFor();
  await run('await skipOpenShift(database);');
  api.shopData = await run(`return shopData('vat', data.testId(1, 1), 0);`);
  expect(await run('return sync.syncNow();')).toBe(true);
  await enter(person);
}
/** กรอกหน้าต่างส่วนลดแล้วยืนยัน */
async function fill(unit: 'เปอร์เซ็นต์' | 'บาท', digits: string, submit: string) {
  await button(unit).click();
  for (const digit of digits)
    await discountDialog().getByRole('button', { name: digit, exact: true }).click();
  await button(submit).click();
}
const finish = async () => {
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
  await pauseTaps();
};
const scan = async (code: string) => {
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
};
/** ชาเขียว 20 × 2 และสบู่ 18 รวม 58 */
async function fillBill() {
  for (const name of ['ชาเขียวขวด', 'ชาเขียวขวด', 'สบู่ก้อน']) await tile(name).click();
  await button(/^(รับเงิน|ดูบิล 3 รายการ) ?58\.00$/).waitFor();
}

describe.each([true, false])('คนขาย (มีเน็ต: %s)', (online) => {
  beforeEach(async () => {
    await openSale();
    await setOnline(online);
    await fillBill();
  });

  it('ลดไม่เกินเพดานได้เองทั้งรายการและทั้งบิล แก้และเอาออกได้', async () => {
    await button('ลดราคา ชาเขียวขวด').click();
    await fill('เปอร์เซ็นต์', '10', 'ลด 4.00 เหลือ 36.00');
    await finish();
    await bill().getByText('ลด 10%').waitFor();
    await bill().getByText('40.00', { exact: true }).waitFor();
    await pay('54.00').waitFor();

    await button('ส่วนลด').click();
    await fill('บาท', '1', 'ลด 1.00 เหลือ 53.00');
    await finish();
    await pay('53.00').waitFor();
    expect(await missing().count()).toBe(0);

    // เลขแรกแทนของเดิม ไม่ต่อท้าย
    await button('ส่วนลด 1 บาท').click();
    await discountDialog().getByRole('button', { name: '1', exact: true }).click();
    await button('ลด 1.00 เหลือ 53.00').waitFor();
    await button('เอาส่วนลดออก').click();
    await finish();
    await pay('54.00').click();
    await paymentPage().waitFor();
  });

  it('เกินเพดานต้องใช้ PIN เจ้าของ ปิดหรือใส่ผิดแล้วส่วนลดเดิมไม่เปลี่ยน', async () => {
    await button('ส่วนลด').click();
    await fill('เปอร์เซ็นต์', '15', 'ลด 8.70 เหลือ 49.30');
    await pinDialog().getByText('ส่วนลดรวมของบิลนี้ จาก 58.00 เหลือ 49.30').waitFor();
    await pinDialog().getByText('8.70 บาท').waitFor();
    await typeOwnerPin('000000');
    await page.getByText('PIN ไม่ถูกต้อง').waitFor();
    await pinDialog().getByRole('button', { name: 'ปิด' }).click();
    // กลับมาพร้อมตัวเลขเดิม
    await pinDialog().waitFor({ state: 'detached' });
    await pauseTaps();
    await pay('58.00').waitFor();
    await button('ลด 8.70 เหลือ 49.30').click();
    api.calls.length = 0;
    await typeOwnerPin();
    await finish();
    await pay('49.30').waitFor();
    expect(await missing().count()).toBe(0);
    expect((await savedCart()).approval?.approvedBy).toBe(OWNER_ID);
    expect(api.calls.filter((call) => call.includes('/auth/'))).toEqual([]);
    await pay('49.30').click();
    await paymentPage().waitFor();
  });

  it('บิลเปลี่ยนหลังอนุมัติ ขอ PIN อีกครั้งตอนรับเงิน', async () => {
    await button('ส่วนลด').click();
    await fill('เปอร์เซ็นต์', '15', 'ลด 8.70 เหลือ 49.30');
    await typeOwnerPin();
    await finish();
    await tile('โซดา').click();
    await missing().waitFor();
    await pay('59.50').click();
    await pinDialog().getByRole('button', { name: 'ปิด' }).click();
    await finish();
    expect(await paymentPage().count()).toBe(0);
    await missing().waitFor();
    await pay('59.50').click();
    await typeOwnerPin();
    await paymentPage().waitFor();
    expect(await missing().count()).toBe(0);
  });
});

describe('แตะซ้ำที่เดิมเร็ว ๆ', () => {
  const centerOf = async (target: Locator) => {
    const box = await target.boundingBox();
    if (!box) throw new Error('ไม่เห็นปุ่มบนจอ');
    return [box.x + box.width / 2, box.y + box.height / 2] as const;
  };

  it('เลขท้ายของ PIN ไม่ใส่สินค้าที่อยู่ข้างหลัง', async () => {
    await openSale();
    await fillBill();
    await button('ส่วนลด').click();
    await fill('เปอร์เซ็นต์', '20', 'ลด 11.60 เหลือ 46.40');
    await typeOwnerPin(OWNER_PIN.slice(0, -1));
    const last = pinDialog().getByRole('button', { name: OWNER_PIN.slice(-1), exact: true });
    const [x, y] = await centerOf(last);
    const isOverProduct = await page.evaluate(
      ([left, top]) =>
        [...document.querySelectorAll('[class*="tile"]')].some((tile) => {
          const box = tile.getBoundingClientRect();
          return left > box.left && left < box.right && top > box.top && top < box.bottom;
        }),
      [x, y] as const,
    );
    expect(isOverProduct, 'ข้างหลังต้องมีสินค้า ไม่งั้นข้อนี้ไม่ได้ทดสอบอะไร').toBe(true);
    await page.mouse.click(x, y);
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
    await page.mouse.click(x, y);
    await pauseTaps();
    await pay('46.40').waitFor();
    expect(await missing().count()).toBe(0);
  });

  it('ปุ่มยืนยันส่วนลดและปุ่มรับเงินไม่ใส่เลขในช่อง PIN', async () => {
    await openSale();
    await fillBill();
    await page.setViewportSize({ width: 360, height: 640 });
    await button(/^ดูบิล/).click();
    await button('ส่วนลด').click();
    await button('20 %').click();
    const twice = async (target: Locator) => {
      await target.scrollIntoViewIfNeeded();
      const [x, y] = await centerOf(target);
      await page.mouse.click(x, y);
      await pinDialog().getByText('PIN 6 หลัก').waitFor();
      await page.mouse.click(x, y);
      await pauseTaps();
      await page.getByRole('img', { name: 'ใส่แล้ว 0 หลัก' }).waitFor();
    };
    await twice(button('ลด 11.60 เหลือ 46.40'));
    await typeOwnerPin();
    await finish();
    await button('เพิ่มจำนวน สบู่ก้อน').click();
    await twice(pay('60.80'));
  });
});

describe('เกินเพดานโดยไม่ได้แตะส่วนลด', () => {
  it('ลบสินค้าจนเกิน แล้วย้อนกลับได้เหมือนเดิม', async () => {
    await openSale();
    await fillBill();
    await button('ส่วนลด').click();
    await fill('บาท', '5', 'ลด 5.00 เหลือ 53.00');
    await finish();
    await button('ลบ ชาเขียวขวด').click();
    await missing().waitFor();
    await button('ย้อนกลับ').click();
    await pay('53.00').waitFor();
    expect(await missing().count()).toBe(0);
  });

  it('เจ้าของลดได้โดยไม่ใส่ PIN แต่เปลี่ยนเป็นคนขายแล้วต้องขอ', async () => {
    await openSale('เจ้าของสมมติ');
    await fillBill();
    await button('ส่วนลด').click();
    await fill('เปอร์เซ็นต์', '50', 'ลด 29.00 เหลือ 29.00');
    await finish();
    expect(await missing().count()).toBe(0);
    await button('เปลี่ยนคนขาย').click();
    await enter('ฝน');
    await missing().waitFor();
    await pay('29.00').click();
    await pinDialog().waitFor();
  });

  it('เจ้าของลดเพดานจากที่อื่น บิลที่ค้างต้องขอ', async () => {
    await openSale();
    await fillBill();
    await button('ส่วนลด').click();
    await fill('เปอร์เซ็นต์', '10', 'ลด 5.80 เหลือ 52.20');
    await finish();
    api.discountCapBp = 0;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await missing().waitFor();
    await button('ส่วนลด 10%').click();
    await page.getByText('ร้านนี้ให้ใส่ PIN เจ้าของทุกครั้งที่ลดราคา').waitFor();
  });
});

describe('ปิดบิลที่ลดเกินเพดาน', () => {
  const CashierId = '00000000-0000-4000-8000-000000000012';
  type Order = { staffId: string; discountApprovedBy: string | null; payments: unknown[] };
  const orders = () =>
    run<Order[]>(`return (await database.operations.toArray())
      .filter(({ type }) => type === 'order.create').map(({ payload }) => payload);`);
  const closed = () => page.getByRole('heading', { name: 'ปิดบิลแล้ว' });
  const discountHalf = async () => {
    await fillBill();
    await button('ส่วนลด').click();
    await fill('เปอร์เซ็นต์', '50', 'ลด 29.00 เหลือ 29.00');
  };

  it('บิลบอกว่าใครขายและใครอนุมัติ', async () => {
    await openSale();
    await discountHalf();
    await typeOwnerPin();
    await finish();
    await pay('29.00').click();
    await button('พอดี').click();
    await button('ปิดบิล').click();
    await closed().waitFor();
    expect(await orders()).toMatchObject([{ staffId: CashierId, discountApprovedBy: OWNER_ID }]);
  });

  it('เปลี่ยนคนขายระหว่างรับเงิน ยอดที่รับยังอยู่ ขอ PIN ก่อนปิด และบิลเป็นของคนที่กดปิด', async () => {
    await openSale('เจ้าของสมมติ');
    await discountHalf();
    await finish();
    await pay('29.00').click();
    await button('20').click();
    await button('รับ 20.00').click();
    await page.getByRole('list', { name: 'ยอดที่รับแล้ว' }).waitFor();
    await button('เปลี่ยนคนขาย').click();
    await button(/^ฝน/).click();
    await typePin(CASHIER_PIN);
    await page.getByRole('list', { name: 'ยอดที่รับแล้ว' }).getByText('20.00').waitFor();

    await button('พอดี').click();
    await button('ปิดบิล').click();
    await pinDialog().getByText('PIN 6 หลัก').waitFor();
    await page.keyboard.press('Escape');
    await finish();
    expect(await orders()).toEqual([]);
    await button('ปิดบิล').click();
    await typeOwnerPin();
    await closed().waitFor();
    const [order, ...others] = await orders();
    expect(others).toEqual([]);
    expect(order).toMatchObject({ staffId: CashierId, discountApprovedBy: OWNER_ID });
    expect(order?.payments).toHaveLength(2);
  });
});

describe('สแกนขณะหน้าต่างเปิดอยู่', () => {
  beforeEach(async () => {
    await openSale();
    await fillBill();
    await button('ส่วนลด').click();
  });

  it('ตัวเลขส่วนลดและบิลไม่เปลี่ยน', async () => {
    await discountDialog().getByRole('button', { name: '5', exact: true }).click();
    await scan('8850000000013');
    await page.getByText('ใส่ส่วนลดให้เสร็จก่อน').waitFor();
    await button('ลด 2.90 เหลือ 55.10').click();
    await finish();
    await pay('55.10').waitFor();
  });

  it('เลขบาร์โค้ดไม่เข้าช่อง PIN และไม่นับเป็นการใส่ผิด', async () => {
    await fill('เปอร์เซ็นต์', '15', 'ลด 8.70 เหลือ 49.30');
    await typeOwnerPin(OWNER_PIN.slice(0, 2));
    await scan('8850000000013');
    await page.getByRole('img', { name: 'ใส่แล้ว 2 หลัก' }).waitFor();
    expect(await page.getByText('PIN ไม่ถูกต้อง').count()).toBe(0);
    await typeOwnerPin(OWNER_PIN.slice(2));
    await finish();
    await pay('49.30').waitFor();
  });

  it('หน้าใส่ PIN ก่อนรับเงินก็ไม่รับการสแกน', async () => {
    await fill('เปอร์เซ็นต์', '15', 'ลด 8.70 เหลือ 49.30');
    await typeOwnerPin();
    await finish();
    await tile('โซดา').click();
    await pay('59.50').click();
    await pinDialog().waitFor();
    await scan('8850000000013');
    await page.getByRole('img', { name: 'ใส่แล้ว 0 หลัก' }).waitFor();
    await typeOwnerPin();
    await paymentPage().getByText('59.50').waitFor();
  });
});

describe('เปิดแอปใหม่กลางบิล', () => {
  async function reopen() {
    // อ่านหลังการบันทึกที่แอปสั่งไว้ก่อนจบ
    await savedCart();
    await openPage();
    await page.goto(web.origin);
    await enter('ฝน');
  }

  it('ส่วนลดและการอนุมัติยังอยู่ ลบจนว่างแล้วบิลถัดไปไม่มีส่วนลด', async () => {
    await openSale();
    await fillBill();
    await button('ลดราคา สบู่ก้อน').click();
    await fill('บาท', '8', 'ลด 8.00 เหลือ 10.00');
    await typeOwnerPin();
    await finish();
    await setOnline(false);
    await setOnline(true);
    await reopen();
    await bill().getByText('ลด 8 บาท').waitFor();
    expect(await missing().count()).toBe(0);
    await pay('50.00').waitFor();

    await button('ลบ ชาเขียวขวด').click();
    await button('ลบ สบู่ก้อน').click();
    await tile('โซดา').click();
    await pay('12.00').waitFor();
    expect(await savedCart()).toMatchObject({ discount: null, approval: null });
  });

  it('บิลจากแอปรุ่นก่อนเปิดได้ และบิลที่รุ่นก่อนแก้ต้องขออนุมัติใหม่', async () => {
    await openSale();
    await fillBill();
    await button('ส่วนลด').click();
    await fill('เปอร์เซ็นต์', '15', 'ลด 8.70 เหลือ 49.30');
    await typeOwnerPin();
    await finish();
    await run(`const [first] = await database.readState('cart');
      await database.writeState('cart', [first]);`);
    await reopen();
    await missing().waitFor();
    await pay('34.00').waitFor();

    await run(`await database.state.delete('cartDiscount');`);
    await reopen();
    await pay('40.00').waitFor();
    expect(await missing().count()).toBe(0);
  });

  it('อ่านส่วนลดไม่ได้ ไม่คิดเงินจนกว่าจะเอาออก', async () => {
    await openSale();
    await fillBill();
    await savedCart();
    await run(
      `await database.writeState('cartDiscount', { discount: { type: 'points' }, approval: null });`,
    );
    await reopen();
    await page.getByRole('alert').getByText('อ่านส่วนลดทั้งบิลไม่ได้').waitFor();
    expect(await button('รับเงิน –').getAttribute('aria-disabled')).toBe('true');
    await button('เอาส่วนลดออก').click();
    await pay('58.00').waitFor();
  });
});

describe('แท็บอื่นขายแทนขณะหน้าต่างเปิดอยู่', () => {
  const elsewhere = () => page.getByRole('heading', { name: 'แอปเปิดอยู่ในอีกแท็บ' });
  /** ให้แท็บที่สองขายแทน แล้วลดทั้งบิล 1 บาทและเพิ่มโซดา ก่อนกลับมาที่แท็บแรก */
  async function sellInSecondTab() {
    const first = page;
    page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(error));
    await page.goto(web.origin);
    await button(/^ฝน/).click();
    await typePin(CASHIER_PIN);
    await button('ใช้แท็บนี้แทน').click();
    await tile('โซดา').click();
    await button('ส่วนลด').click();
    await fill('บาท', '1', 'ลด 1.00 เหลือ 69.00');
    await finish();
    await pay('69.00').waitFor();
    const second = page;
    page = first;
    await elsewhere().waitFor();
    expect(await page.getByRole('dialog').count()).toBe(0);
    return second;
  }

  it.each(['หน้าส่วนลด', 'หน้าใส่ PIN'])('%s ปิดตาม และไม่เขียนทับบิลใหม่', async (open) => {
    await openSale();
    await fillBill();
    await button('ส่วนลด').click();
    if (open === 'หน้าใส่ PIN') {
      await fill('เปอร์เซ็นต์', '15', 'ลด 8.70 เหลือ 49.30');
      await pinDialog().getByText('PIN 6 หลัก').waitFor();
    }
    await sellInSecondTab();
    expect(await savedCart()).toMatchObject({
      lines: [{}, {}, {}],
      discount: { type: 'amount' },
      approval: null,
    });

    await button('ใช้แท็บนี้แทน').click();
    await pay('69.00').waitFor();
    expect(await page.getByRole('dialog').count()).toBe(0);
  });
});

describe.each([360, 600, 960, 1280])('จอกว้าง %i px', (width) => {
  it.each(['normal', 'large'])('ตัวหนังสือ %s ไม่ล้น จุดกดใหญ่พอ และผ่าน axe', async (size) => {
    await openSale();
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate((value) => {
      document.documentElement.dataset.textSize = value;
      return document.fonts.ready;
    }, size);
    const check = async (name: string) => {
      await expectAccessible(page);
      await page.screenshot({ path: `test-results/ui/discount-${width}-${size}-${name}.png` });
    };
    await fillBill();
    await tile('ไข่ไก่').click();
    if (width < 960) await button(/^ดูบิล/).click();
    await button('ลดราคา ไข่ไก่ (ฟอง)').click();
    await fill('บาท', '1', 'ลด 1.00 เหลือ 4.00');
    await typeOwnerPin();
    await finish();
    await button('ส่วนลด').click();
    await button('20 %').click();
    await page.getByText('ส่วนลดของบิลนี้เกิน 10%').waitFor();
    await check('dialog');
    await button(/^ลด .* เหลือ/).click();
    await pinDialog().getByText('PIN 6 หลัก').waitFor();
    await check('pin');
    await typeOwnerPin();
    await finish();
    await button('เพิ่มจำนวน สบู่ก้อน').click();
    await missing().waitFor();
    await check('bill');
  });
});
