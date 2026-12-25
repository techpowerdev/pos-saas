import { type OrderCreate, orderCreateSchema, promptpayPayload, verifyBill } from '@pos/core';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { expectAccessible, readQr, startSaleTest } from './web.ts';

let web: Awaited<ReturnType<typeof startSaleTest>>;
let browser: Browser;
let page: Page;
const pageErrors: Error[] = [];

beforeAll(async () => {
  web = await startSaleTest('payment-test');
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  await web?.close();
});
beforeEach(async () => {
  pageErrors.length = 0;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', (error) => pageErrors.push(error));
});
afterEach(async () => {
  await page.context().close();
  expect(pageErrors).toEqual([]);
});

const button = (name: string | RegExp, target = page) =>
  target.getByRole('button', { name, exact: typeof name === 'string' });
const tile = (name: string) => page.locator('[class*="grid"] button').filter({ hasText: name });
const search = () => page.getByRole('textbox', { name: 'ค้นหาสินค้า' });
const payment = () => page.getByRole('region', { name: 'รับเงิน', exact: true });
const closed = () => page.getByRole('region', { name: 'ปิดบิลแล้ว' });
const shown = (name: string) => payment().getByRole('status', { name, exact: true }).innerText();
const qr = () => payment().getByRole('img', { name: /^QR พร้อมเพย์/ });
/** เลขพร้อมเพย์ของร้านสมมติในหน้าลองขาย */
const promptpayId = '0000000000001';
const received = () => page.getByRole('list', { name: 'ยอดที่รับแล้ว' }).getByRole('listitem');
/** ชุดทดสอบแตะเร็วกว่าคน การแตะที่เดิมทันทีจึงถูกนับเป็นการแตะซ้ำ */
const pauseTaps = () => page.waitForTimeout(550);
const press = async (...names: string[]) => {
  for (const name of names) await button(name).click();
};
const open = async (query = '') => {
  await page.goto(`${web.url}${query}`);
  await search().waitFor();
};
const startPaying = async () => {
  if ((page.viewportSize()?.width ?? 0) < 960) await button(/^ดูบิล/).click();
  await pauseTaps();
  await button(/^รับเงิน/).click();
  await payment().waitFor();
  await pauseTaps();
};
/** ผงซักฟอก 1,045 ชาเขียว 20 สบู่ 18 โซดา 12 */
const sell = async (...names: string[]) => {
  for (const name of names) await tile(name).click();
  await startPaying();
};
const scan = async (code: string) => {
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
};

type Saved = {
  orders: { payload: OrderCreate; document: { docNo: number; prefix: string } }[];
  state: Record<string, unknown>;
};
/** สิ่งที่อยู่ในเครื่องจริง อ่านจากนอกแอป */
const saved = () =>
  page.evaluate(async () => {
    const names = (await indexedDB.databases()).map(({ name }) => name ?? '');
    const opening = indexedDB.open(names.find((value) => /^pos-(?!app)/.test(value)) ?? '');
    await new Promise((resolve) => {
      opening.onsuccess = resolve;
    });
    const reading = opening.result.transaction(['state', 'operations']);
    const all = (store: string) =>
      new Promise<Record<string, unknown>[]>((resolve) => {
        const request = reading.objectStore(store).getAll();
        request.onsuccess = () => resolve(request.result);
      });
    const [state, operations] = await Promise.all([all('state'), all('operations')]);
    opening.result.close();
    return {
      orders: operations.filter(({ type }) => type === 'order.create'),
      state: Object.fromEntries(state.map(({ key, value }) => [key, value])),
    } as unknown;
  }) as Promise<Saved>;

/** ตรวจแบบเดียวกับที่เซิร์ฟเวอร์ตรวจ */
function checkOrder(payload: unknown): OrderCreate {
  const order = orderCreateSchema.parse(payload);
  expect(verifyBill(order)).toEqual([]);
  const paid = order.payments.reduce((total, { amountSatang }) => total + amountSatang, 0);
  expect(paid).toBe(order.totalSatang);
  return order;
}

describe.each([true, false])('รับเงินและปิดบิล (มีเน็ต: %s)', (online) => {
  beforeEach(async () => {
    await open();
    await page.context().setOffline(!online);
  });

  it('เงินสดพอดีจบใน 3 แตะ บิลถูกล้าง และขายบิลต่อไปได้', async () => {
    await tile('โซดา').click();
    await button('รับเงิน 12.00').click();
    await button('พอดี').click();
    await button('ปิดบิล').click();
    await closed().getByText('R01A-000001').waitFor();
    await closed().getByText('0.00', { exact: true }).waitFor();
    const { orders, state } = await saved();
    expect(orders).toHaveLength(1);
    const order = checkOrder(orders[0]?.payload);
    expect(order).toMatchObject({ channel: 'counter', queueNo: null, totalSatang: 1200 });
    expect(order.payments).toMatchObject([
      { method: 'cash', amountSatang: 1200, tenderedSatang: 1200 },
    ]);
    expect(state).toMatchObject({ cart: [], cartPayments: [] });

    await button('ขายบิลต่อไป').click();
    await page.getByText('บิลยังว่าง').waitFor();
    await pauseTaps();
    await sell('สบู่ก้อน');
    await press('พอดี', 'ปิดบิล');
    await closed().getByText('R01A-000002').waitFor();
  });

  it('ปุ่มธนบัตรและแป้นตัวเลขได้ยอดรับมา เงินทอน และยอดที่ขาดถูกต้อง', async () => {
    // 1,045 + 20 + 13.50 = 1,078.50
    await sell('ผงซักฟอก', 'ชาเขียวขวด', 'นมกล่องจืด');
    expect(await shown('ยอดที่ต้องรับ')).toBe('1,078.50');
    await press('1,000');
    expect(await shown('ผลต่าง')).toBe('78.50');
    await payment().getByText('ยังขาด').waitFor();
    await press('50', '20', '20');
    expect([await shown('รับมา'), await shown('ผลต่าง')]).toEqual(['1,090.00', '11.50']);
    await payment().getByText('เงินทอน').waitFor();
    await press('พอดี');
    expect([await shown('รับมา'), await shown('ผลต่าง')]).toEqual(['1,078.50', '0.00']);
    await press('1', '2', '00');
    expect([await shown('รับมา'), await shown('ผลต่าง')]).toEqual(['1,200.00', '121.50']);
    await press('ปิดบิล');
    await closed().getByText('121.50').waitFor();
    const { orders } = await saved();
    expect(checkOrder(orders[0]?.payload).payments).toMatchObject([
      { amountSatang: 107_850, tenderedSatang: 120_000 },
    ]);
  });

  it('จ่ายหลายวิธี ยอดรวมเท่ายอดบิล และทอนจากเงินสดเท่านั้น', async () => {
    await sell('ผงซักฟอก');
    await press('โอน');
    await payment().getByText('อย่าดูจากสลิปอย่างเดียว').waitFor();
    await press('5', '00', 'เห็นเงินเข้าแล้ว รับ 500.00');
    await received().filter({ hasText: 'รับโอนแล้ว' }).waitFor();
    expect(await shown('ยอดที่ต้องรับ')).toBe('545.00');
    await press('บัตร', '1', '00', 'รูดบัตรผ่านแล้ว รับ 100.00');
    await received().filter({ hasText: 'รับบัตรแล้ว' }).waitFor();
    await press('บัตร', '9', '00');
    await payment().getByText('รับเกินยอดที่เหลือไม่ได้').waitFor();
    expect(await button('ใส่ยอดที่รับ').getAttribute('aria-disabled')).toBe('true');
    await press('เงินสด', '500', 'ปิดบิล');
    await closed().getByText('55.00').waitFor();
    const { orders } = await saved();
    expect(
      checkOrder(orders[0]?.payload).payments.map((item) => [
        item.method,
        item.amountSatang,
        item.tenderedSatang,
      ]),
    ).toEqual([
      ['transfer', 50_000, null],
      ['card', 10_000, null],
      ['cash', 44_500, 50_000],
    ]);
  });
});

describe.each([
  [360, 640, true],
  [360, 800, false],
  [600, 960, true],
  [1280, 800, false],
])('พร้อมเพย์ จอ %i×%i (มีเน็ต: %s)', (width, height, online) => {
  beforeEach(async () => {
    await page.setViewportSize({ width, height });
    await open();
    await page.context().setOffline(!online);
  });

  it('QR เห็นทั้งภาพและมียอดที่เหลือ ปิดบิลเมื่อคนขายยืนยัน', async () => {
    // 1,045 + 13.50 = 1,058.50
    await sell('ผงซักฟอก', 'นมกล่องจืด');
    expect(await qr().count()).toBe(0);
    await press('พร้อมเพย์');
    await qr().waitFor();
    expect(await readQr(qr())).toBe(promptpayPayload(promptpayId, 105_850));
    // ไม่มีที่ให้พิมพ์ยอดเอง
    expect(await button('5').count()).toBe(0);
    expect(await button('เต็มจำนวน').count()).toBe(0);
    await payment().getByText('ร้านสมมติ ห้ามโอนจริง').waitFor();
    await payment().getByText('ดูว่าเงินเข้าในแอปธนาคารของร้าน').waitFor();
    expect(await payment().getByText('เครื่องนี้ไม่มีเน็ต').count()).toBe(online ? 0 : 1);
    // ภาพ ยอด และชื่อบัญชีอยู่เหนือปุ่มปิดบิลโดยไม่ต้องเลื่อน
    const isWhole = await qr().evaluate((image) => {
      const box = (image.parentElement ?? image).getBoundingClientRect();
      const area = image.closest('[class*="scroll"]')?.getBoundingClientRect();
      return area !== undefined && box.top >= area.top - 1 && box.bottom <= area.bottom + 1;
    });
    expect(isWhole).toBe(true);

    await press('เงินสด');
    expect(await qr().count()).toBe(0);
    await press('1,000', 'รับ 1,000.00');
    await received().waitFor();
    expect(await qr().count()).toBe(0);
    await press('พร้อมเพย์');
    expect(await readQr(qr())).toBe(promptpayPayload(promptpayId, 5850));
    expect((await saved()).orders).toEqual([]);

    await pauseTaps();
    await press('เห็นเงินเข้าแล้ว ปิดบิล');
    await closed().waitFor();
    expect(await qr().count()).toBe(0);
    expect(checkOrder((await saved()).orders[0]?.payload).payments).toMatchObject([
      { method: 'cash', amountSatang: 100_000 },
      { method: 'promptpay', amountSatang: 5850, tenderedSatang: null },
    ]);
  });
});

describe('ยอดที่รับไว้แล้ว', () => {
  beforeEach(async () => {
    await open();
    await sell('ผงซักฟอก');
    await press('500', 'รับ 500.00');
    await received().waitFor();
  });

  it('เปิดแอปใหม่ยังอยู่ แก้บิลไม่ได้จนกว่าจะลบ และลบแล้วแก้ได้', async () => {
    await page.reload();
    await received().filter({ hasText: '500.00' }).waitFor();
    expect(await search().count()).toBe(0);
    expect(await button('กลับไปที่บิล').getAttribute('aria-disabled')).toBe('true');
    await scan('8850000000013');
    await payment().getByText('สินค้าที่สแกนไม่ได้ใส่บิล').waitFor();

    await press('ลบเงินสด 500.00', 'ไม่ลบ');
    expect(await received().count()).toBe(1);
    await pauseTaps();
    await press('ลบเงินสด 500.00', 'คืนเงินแล้ว ลบยอดนี้');
    await expect.poll(() => received().count()).toBe(0);
    await pauseTaps();
    await press('กลับไปที่บิล', 'เพิ่มจำนวน ผงซักฟอกสูตรเข้มข้นกลิ่นดอกไม้ ถุงเติมขนาดใหญ่พิเศษ');
    await button('รับเงิน 2,090.00').waitFor();
    expect((await saved()).state.cartPayments).toEqual([]);
  });

  it('รับต่อจนครบแล้วปิดบิลได้หลังเปิดแอปใหม่', async () => {
    await page.reload();
    await received().waitFor();
    await press('โอน', 'เห็นเงินเข้าแล้ว ปิดบิล');
    await closed().waitFor();
    const { orders, state } = await saved();
    expect(checkOrder(orders[0]?.payload).payments).toHaveLength(2);
    expect(state.cartPayments).toEqual([]);
    await page.reload();
    await page.getByText('บิลยังว่าง').waitFor();
  });
});

describe('แตะซ้ำ', () => {
  it.each([
    [360, 640],
    [360, 800],
    [600, 960],
    [1280, 800],
  ])('จอ %i×%i แตะที่เดิมรัว ๆ ไม่ข้ามหน้ารับเงินหรือหน้าเงินทอน และได้บิลเดียว', async (width, height) => {
    await page.setViewportSize({ width, height });
    await open();
    const hammer = async (name: string | RegExp) => {
      const box = await button(name).boundingBox();
      if (!box) throw new Error(`ไม่เห็นปุ่ม ${name}`);
      for (let count = 0; count < 8; count += 1) {
        await page.mouse.click(box.x + box.width * 0.7, box.y + box.height / 2);
        await page.waitForTimeout(90);
      }
      await pauseTaps();
    };
    await tile('โซดา').click();
    if (width < 960) {
      await hammer(/^ดูบิล/);
      expect(await payment().count()).toBe(0);
    }
    await hammer(/^รับเงิน/);
    expect(await shown('รับมา')).toBe('0.00');
    // รับบางส่วนแล้วแตะซ้ำ ต้องไม่รับยอดถัดไป
    await button('5').click();
    await hammer('รับ 5.00');
    expect(await received().count()).toBe(1);
    await button('20').click();
    await hammer('ปิดบิล');
    await closed().getByText('13.00').waitFor();
    await hammer('ขายบิลต่อไป');
    await search().waitFor();
    const { orders, state } = await saved();
    expect(orders).toHaveLength(1);
    expect(state.cart).toEqual([]);
  });

  it('จอเตี้ยแตะปุ่มส่วนลดซ้ำ ไม่ใส่เลขในหน้าต่างส่วนลด', async () => {
    await page.setViewportSize({ width: 360, height: 640 });
    await open();
    await tile('โซดา').click();
    await button(/^ดูบิล/).click();
    await pauseTaps();
    for (const name of ['ส่วนลด', 'ลดราคา โซดา']) {
      await button(name).click({ clickCount: 3, delay: 20 });
      await pauseTaps();
      expect(await page.getByRole('status', { name: 'ตัวเลขที่ใส่' }).innerText()).toBe('0 %');
      await page.keyboard.press('Escape');
      await pauseTaps();
    }
  });
});

describe('บิลแบบอื่น', () => {
  it('บิล 0 บาทปิดได้โดยไม่มีการรับเงิน', async () => {
    await open('?seller=owner');
    await tile('โซดา').click();
    await press('ส่วนลด', '1', '00');
    await button('ลด 12.00 เหลือ 0.00').click();
    await pauseTaps();
    await startPaying();
    await press('ปิดบิล');
    await closed().waitFor();
    const order = checkOrder((await saved()).orders[0]?.payload);
    expect(order).toMatchObject({ totalSatang: 0, payments: [], discountApprovedBy: null });
  });

  it('ร้านกาแฟได้เลขคิว กินที่ร้าน และตัวเลือกในบิล', async () => {
    await open('?shop=cafe');
    await tile('ลาเต้เย็น').click();
    await button(/^ไข่มุก/).click();
    await button(/^ใส่บิล/).click();
    await pauseTaps();
    await press('กินที่ร้าน');
    await startPaying();
    await press('พอดี', 'ปิดบิล');
    await closed().getByText('กินที่ร้าน').waitFor();
    const order = checkOrder((await saved()).orders[0]?.payload);
    expect(order).toMatchObject({ channel: 'dine_in', queueNo: '1' });
    expect(order.lines[0]?.modifiers.map(({ name }) => name)).toContain('ไข่มุก');
  });

  it('ร้านไม่จด VAT และของชั่งน้ำหนัก', async () => {
    await open('?shop=no-vat');
    await tile('หอมแดง').click();
    await press('8', '5', '5');
    await button(/^ใส่บิล/).click();
    await pauseTaps();
    await startPaying();
    // ร้านนี้ยังไม่ตั้งพร้อมเพย์
    expect(await button('พร้อมเพย์').count()).toBe(0);
    await press('บัตร', 'รูดบัตรผ่านแล้ว ปิดบิล');
    await closed().waitFor();
    const order = checkOrder((await saved()).orders[0]?.payload);
    expect(order).toMatchObject({ vatRateBp: null, totalSatang: 6840 });
    expect(order.lines[0]).toMatchObject({ sellBy: 'weight', qtyMilli: 855, trackStock: true });
  });

  it('สแกนที่หน้าปิดบิลแล้วเริ่มบิลใหม่ และยังบอกเงินทอนของบิลก่อน', async () => {
    await open();
    await sell('โซดา');
    await press('100', 'ปิดบิล');
    await closed().waitFor();
    await scan('8850000000013');
    await page
      .getByRole('region', { name: 'บิล', exact: true })
      .getByText('บิลก่อนทอน 88.00 สแกนแล้ว: น้ำดื่ม 600 มล.')
      .waitFor();
    await button('รับเงิน 7.00').waitFor();
  });
});

describe('บันทึกไม่ได้', () => {
  type Fault = 'full' | 'blocked' | 'lost-reply';
  /** `blocked` คืออ่านก็ไม่ได้ `lost-reply` คือบันทึกสำเร็จแล้วแต่เบราว์เซอร์บอกว่าล้ม */
  const breakStorage = (kind: Fault) =>
    page.evaluate((fault) => {
      const store = IDBObjectStore.prototype;
      const { put, get } = store;
      Object.assign(globalThis, {
        faults: 0,
        repairStorage: () => Object.assign(store, { put, get }),
      });
      const fail = (name: string) => () => {
        Object.assign(globalThis, { faults: 1 });
        throw new DOMException('', name);
      };
      if (fault === 'full') store.put = fail('QuotaExceededError');
      if (fault === 'blocked') store.get = fail('UnknownError');
      if (fault === 'lost-reply') {
        // ทั้งการเก็บยอดที่รับและการปิดบิลเขียนแถวนี้
        store.put = function (this: IDBObjectStore, ...args) {
          const [row] = args;
          if (row?.key !== 'cartPayments') return put.apply(this, args);
          const { transaction } = this;
          transaction.oncomplete = () => {
            Object.assign(globalThis, { faults: 1 });
            transaction.onabort?.(new Event('abort'));
          };
          return put.apply(this, args);
        };
      }
    }, kind);
  /** ตรวจด้วยว่าความเสียหายเกิดจริง ไม่ใช่ผ่านเพราะไม่ได้ทำให้เสีย */
  const repair = async () => {
    const faults = await page.evaluate(() => {
      const broken = globalThis as unknown as { faults: number; repairStorage(): void };
      broken.repairStorage();
      return broken.faults;
    });
    expect(faults).toBe(1);
  };

  beforeEach(async () => {
    await open();
    await sell('ผงซักฟอก');
  });

  it('พื้นที่เต็มตอนรับบางส่วน ไม่นับว่ารับ และลองใหม่ได้', async () => {
    await press('500');
    await breakStorage('full');
    await press('รับ 500.00');
    await payment().getByText('ยังไม่ได้บันทึกยอดที่รับ').waitFor();
    expect(await received().count()).toBe(0);
    await repair();
    await pauseTaps();
    await press('รับ 500.00');
    await received().waitFor();
  });

  it('เก็บและลบยอดได้แล้วแต่เบราว์เซอร์บอกว่าล้ม จอตรวจเจอเองและยอดไม่ซ้ำ', async () => {
    await press('500');
    await breakStorage('lost-reply');
    await press('รับ 500.00');
    await received().waitFor();
    await repair();
    expect(await payment().getByText('ยังไม่ได้บันทึกยอดที่รับ').count()).toBe(0);
    expect((await saved()).state.cartPayments).toHaveLength(1);

    await pauseTaps();
    await press('ลบเงินสด 500.00');
    await breakStorage('lost-reply');
    await press('คืนเงินแล้ว ลบยอดนี้');
    await expect.poll(() => received().count()).toBe(0);
    await repair();
    expect(await payment().getByText('ยังไม่ได้ลบยอดที่รับ').count()).toBe(0);
    expect((await saved()).state.cartPayments).toEqual([]);
  });

  it('พื้นที่เต็มตอนปิดบิล บิลและยอดที่รับอยู่ครบ ไม่กินเลข แล้วปิดได้', async () => {
    await press('500', 'รับ 500.00');
    await received().waitFor();
    await pauseTaps();
    await press('1,000');
    await breakStorage('full');
    await press('ปิดบิล');
    await payment().getByText('ยังไม่ได้ปิดบิล อย่าเพิ่งให้ลูกค้าไป').waitFor();
    await repair();
    const { orders, state } = await saved();
    expect(orders).toEqual([]);
    expect(state.cart).toHaveLength(1);
    expect(state.cartPayments).toHaveLength(1);
    await pauseTaps();
    await press('ปิดบิล');
    await closed().getByText('R01A-000001').waitFor();
    await closed().getByText('455.00').waitFor();
  });

  it('พื้นที่เต็มหลังเงินพร้อมเพย์เข้า บอกว่าอย่ารับซ้ำและซ่อน QR จนกว่าจะเลือกใหม่', async () => {
    await press('พร้อมเพย์');
    await qr().waitFor();
    await breakStorage('full');
    await press('เห็นเงินเข้าแล้ว ปิดบิล');
    await payment().getByText('อย่ารับเงินซ้ำ').waitFor();
    await payment().getByText('ซ่อน QR ไว้').waitFor();
    expect(await qr().count()).toBe(0);
    await repair();
    await press('พร้อมเพย์');
    await qr().waitFor();
    await pauseTaps();
    await press('เห็นเงินเข้าแล้ว ปิดบิล');
    await closed().getByText('R01A-000001').waitFor();
    expect((await saved()).orders).toHaveLength(1);
  });

  it('บันทึกแล้วแต่เบราว์เซอร์บอกว่าล้ม จอตรวจเจอเองและได้บิลเดียว', async () => {
    await press('พอดี');
    await breakStorage('lost-reply');
    await press('ปิดบิล');
    await closed().getByText('R01A-000001').waitFor();
    await repair();
    const { orders, state } = await saved();
    expect(orders).toHaveLength(1);
    expect(state.cart).toEqual([]);
  });

  it('ไม่รู้ผลและอ่านไม่ได้ ทำได้แค่ตรวจอีกครั้ง แล้วได้บิลเดียว', async () => {
    await press('พอดี');
    await breakStorage('blocked');
    await press('ปิดบิล');
    await payment().getByText('ยังไม่แน่ใจว่าปิดบิลแล้วหรือยัง').waitFor();
    expect(await button('กลับไปที่บิล').getAttribute('aria-disabled')).toBe('true');
    await repair();
    await pauseTaps();
    await press('ตรวจอีกครั้ง');
    await closed().getByText('R01A-000001').waitFor();
    expect((await saved()).orders).toHaveLength(1);
  });

  it('อีกแท็บขายแทนระหว่างรับเงิน ไม่บันทึกจากแท็บเดิม และยอดที่รับไว้ตามไป', async () => {
    await press('500', 'รับ 500.00');
    await received().waitFor();
    const first = page;
    const second = await page.context().newPage();
    await second.goto(web.url);
    await button('ใช้แท็บนี้แทน', second).click();
    await first.getByRole('heading', { name: 'แอปเปิดอยู่ในอีกแท็บ' }).waitFor();
    page = second;
    await received().filter({ hasText: '500.00' }).waitFor();
    await press('พอดี', 'ปิดบิล');
    await closed().waitFor();
    expect((await saved()).orders).toHaveLength(1);
  });
});

describe.each([360, 600, 960, 1280])('จอกว้าง %i px', (width) => {
  it.each(['normal', 'large'])('ตัวหนังสือ %s ไม่ล้นและผ่านตัวตรวจ', async (size) => {
    const look = async (name: string) => {
      await page.evaluate(() => document.fonts.ready);
      await expectAccessible(page);
      await page.screenshot({ path: `test-results/ui/payment-${width}-${size}-${name}.png` });
    };
    await page.setViewportSize({ width, height: 800 });
    await open(`?shop=cafe&text=${size}`);
    await tile('ลาเต้เย็น').click();
    await button(/^ใส่บิล/).click();
    await pauseTaps();
    await tile('ผงซักฟอก').click();
    await startPaying();
    await look('empty');
    await press('1,000');
    await look('short');
    await press('พร้อมเพย์');
    await look('promptpay');
    await press('เงินสด', '1,000');
    await button(/^รับ 1,000/).click();
    await received().waitFor();
    await press('โอน');
    await look('transfer');
    await press('ลบเงินสด 1,000.00');
    await look('remove');
    await press('ไม่ลบ');
    await pauseTaps();
    await press('เงินสด', '500');
    await look('change');
    await press('ปิดบิล');
    await closed().waitFor();
    await look('closed');
  });
});
