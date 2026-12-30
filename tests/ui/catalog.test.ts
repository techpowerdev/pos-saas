import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeApi, pairingCode, smsCode } from './fake-api.ts';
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
const field = (label: string) => page.getByLabel(label, { exact: true });
const heading = (name: string) => page.getByRole('heading', { name, exact: true });
const dialog = () => page.getByRole('dialog');
const row = (name: string) => page.getByRole('listitem').filter({ hasText: name });
const priceOf = (text: string) => row('ลาเต้เย็น').getByText(text, { exact: true });
const toggle = (label: string) => page.getByRole('switch', { name: label });
const save = () => button('บันทึก').click();

/** มือถือของเจ้าของที่เข้าด้วย SMS */
async function openCatalog() {
  api.signInAs('otp');
  await page.goto(web.origin);
  await button('สินค้า').click();
  await heading('สินค้า').waitFor();
}
async function typePin(pin: string) {
  for (const digit of pin) await button(digit).click();
}
/** เครื่องขายที่จับคู่แล้ว */
async function openDevice() {
  await page.goto(web.origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await field('รหัสจับคู่ 8 หลัก').fill(pairingCode);
  await button('จับคู่เครื่อง').click();
  await heading('ใครกำลังขาย').waitFor();
}
const saved = (name: string) => api.catalog.products.find((product) => product.name === name);
const patches = () => api.calls.filter((call) => call.startsWith('PATCH')).length;
async function setOnline(online: boolean) {
  api.online = online;
  await context.setOffline(!online);
}

function fillShop() {
  api.catalog.vatRegistered = true;
  const coffee = api.addCategory('กาแฟ');
  const bakery = api.addCategory('เบเกอรี่');
  const menu = api.addCategory('เมนูแนะนำ');
  const size = api.addModifierGroup('ขนาด', [
    ['แก้วเล็ก', 0],
    ['แก้วใหญ่', 1000],
  ]);
  const latte = api.addProduct({
    name: 'ลาเต้เย็น',
    categoryId: coffee,
    priceSatang: 6500,
    costSatang: 2200,
    unitName: 'แก้ว',
    sku: 'CF-02',
    barcodes: ['8850000000013'],
    modifierGroupIds: [size.id],
  });
  api.addProduct({ name: 'ครัวซองต์เนยสด', categoryId: bakery, priceSatang: 7500 });
  api.addProduct({
    name: 'เมล็ดกาแฟคั่วกลางจากดอยสูงถุงใหญ่พิเศษ',
    priceSatang: 42_050,
    sellBy: 'weight',
    unitName: 'กก.',
    isAvailable: false,
  });
  return { latte, coffee, menu, size };
}

describe('เพิ่มสินค้า', () => {
  it('ใส่ชื่อและราคาอย่างเดียว กดซ้ำหรือคำตอบหาย ได้สินค้าตัวเดียว', async () => {
    await openCatalog();
    await page.getByText('ยังไม่มีสินค้า').waitFor();
    await button('เพิ่มสินค้า').click();
    expect(await toggle('มี VAT').count(), 'ร้านไม่จด VAT ไม่เห็นช่อง VAT').toBe(0);
    await save();
    await page.getByText('กรุณาใส่ชื่อสินค้า').waitFor();
    await page.getByText('ใส่เป็นตัวเลขไม่เกิน 1,000,000').waitFor();
    expect(api.calls).not.toContain('POST /v1/products');

    await field('ชื่อสินค้า').fill('โซดา');
    await field('ราคาขาย').fill('19.99');
    api.loseReplyTo = 'POST /v1/products';
    await save();
    await page.getByText('เน็ตหลุด ค่าที่กรอกไว้ยังอยู่').waitFor();
    expect(await field('ราคาขาย').inputValue()).toBe('19.99');
    // แก้ราคาก่อนส่งซ้ำ ค่าสุดท้ายต้องเป็นค่าที่เห็นบนจอ
    await field('ราคาขาย').fill('20.01');
    await button('บันทึก').and(page.locator(':not([aria-disabled])')).click({ timeout: 15_000 });
    await page.getByText('บันทึก โซดา แล้ว').waitFor();
    expect(api.catalog.products).toMatchObject([{ name: 'โซดา', priceSatang: 2001 }]);
    await row('โซดา').getByText('20.01').waitFor();
  });

  it('ขายตามน้ำหนัก ยกเว้น VAT และใส่บาร์โค้ดด้วยเครื่องสแกนแม้แป้นพิมพ์เป็นภาษาไทย', async () => {
    fillShop();
    await openCatalog();
    await button('เพิ่มสินค้า').click();
    await field('ชื่อสินค้า').fill('หอมแดง');
    await toggle('ขายตามน้ำหนัก').click();
    await field('ราคาต่อ กก. (รวม VAT)').fill('1,080.5');
    expect(await field('หน่วย').inputValue()).toBe('กก.');
    await toggle('มี VAT').click();
    await toggle('ตัดสต๊อก').click();
    await field('หมวด').selectOption('เมนูแนะนำ');
    await field('บาร์โค้ด (ถ้ามี)').focus();
    for (const [key, code] of [
      ['ๅ', 'Digit1'],
      ['/', 'Digit2'],
      ['-', 'Digit3'],
      ['ภ', 'Digit4'],
      ['Enter', 'Enter'],
    ] as const) {
      await page.evaluate(
        ([key, code]) =>
          document.activeElement?.dispatchEvent(
            new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true }),
          ),
        [key, code] as const,
      );
    }
    expect(await field('บาร์โค้ด (ถ้ามี)').inputValue()).toBe('1234');
    await button('เพิ่มบาร์โค้ดอีกเลข').click();
    await field('บาร์โค้ดที่ 2').fill('AB-99');
    await save();
    await page.getByText('บันทึก หอมแดง แล้ว').waitFor();
    expect(saved('หอมแดง')).toMatchObject({
      sellBy: 'weight',
      unitName: 'กก.',
      priceSatang: 108_050,
      taxCategory: 'exempt',
      trackStock: true,
      barcodes: ['1234', 'AB-99'],
    });
  });

  it('บาร์โค้ดซ้ำบอกชื่อสินค้าที่ใช้อยู่ และค่าที่กรอกยังอยู่', async () => {
    fillShop();
    await openCatalog();
    await button('เพิ่มสินค้า').click();
    await field('ชื่อสินค้า').fill('ลาเต้ร้อน');
    await field('ราคาขาย (รวม VAT)').fill('60');
    await field('บาร์โค้ด (ถ้ามี)').fill('8850000000013');
    await save();
    await page.getByRole('alert').getByText('“ลาเต้เย็น”').waitFor();
    expect(await field('ชื่อสินค้า').inputValue()).toBe('ลาเต้ร้อน');
  });
});

describe('รายการสินค้า', () => {
  it('ค้นด้วยชื่อ รหัส และบาร์โค้ดในร้านที่มี 2,000 รายการ', async () => {
    fillShop();
    for (let n = 1; n <= 2000; n += 1) {
      const code = String(n).padStart(4, '0');
      api.addProduct({ name: `สินค้า ${code}`, sku: `SKU-${code}`, barcodes: [`777${code}`] });
    }
    await openCatalog();
    const search = field('ค้นหาสินค้า');
    for (const [query, name] of [
      ['สินค้า1987', 'สินค้า 1987'],
      ['sku-0042', 'สินค้า 0042'],
      ['7771500', 'สินค้า 1500'],
    ] as const) {
      await search.fill(query);
      await row(name).waitFor();
      await expect.poll(() => page.getByRole('listitem').count()).toBe(1);
    }
    await search.fill('ไม่มีแน่');
    await page.getByText('ไม่พบสินค้าที่ค้นหา').waitFor();
    await button('ไม่มีหมวด').click();
    expect(await search.inputValue()).toBe('');
    await row('สินค้า 0001').waitFor();

    // เลื่อนลงไปแก้แล้วกลับมาอยู่ที่เดิม
    await row('สินค้า 0050').scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => scrollY);
    expect(before).toBeGreaterThan(500);
    await button(/^สินค้า 0050/).click();
    await heading('สินค้า 0050').waitFor();
    await page.getByRole('main').getByRole('button', { name: 'สินค้า', exact: true }).click();
    await row('สินค้า 0050').waitFor();
    expect(Math.abs((await page.evaluate(() => scrollY)) - before)).toBeLessThan(100);
  });

  it('ตั้งว่าหมด กลับมาขาย และเลิกขายแม้คำตอบแรกหาย', async () => {
    fillShop();
    await openCatalog();
    await button('ตั้งว่าหมด ลาเต้เย็น').click();
    await row('ลาเต้เย็น').getByText('หมดชั่วคราว').waitFor();
    expect(saved('ลาเต้เย็น')?.isAvailable).toBe(false);
    await button('กลับมาขาย ลาเต้เย็น').click();
    await button('ตั้งว่าหมด ลาเต้เย็น').waitFor();

    await button(/^ลาเต้เย็น/).click();
    await button('เลิกขายสินค้านี้').click();
    api.loseReplyTo = 'PATCH /v1/products';
    await dialog().getByRole('button', { name: 'เลิกขาย', exact: true }).click();
    await dialog().getByText('เน็ตหลุด').waitFor();
    await dialog().getByText('เน็ตหลุด').waitFor({ state: 'detached', timeout: 15_000 });
    await dialog().getByRole('button', { name: 'เลิกขาย', exact: true }).click();
    await page.getByText('เลิกขาย ลาเต้เย็น แล้ว').waitFor();
    expect(await row('ลาเต้เย็น').count()).toBe(0);
  });

  it('คนอื่นแก้ก่อน ปุ่มตั้งว่าหมดไม่ทับและแสดงค่าล่าสุด', async () => {
    const { latte } = fillShop();
    await openCatalog();
    api.editProduct(latte.id, { priceSatang: 6800 });
    await button('ตั้งว่าหมด ลาเต้เย็น').click();
    await page.getByRole('alert').getByText('มีคนแก้สินค้านี้ก่อนคุณ').waitFor();
    await priceOf('68').waitFor();
    await button('ตั้งว่าหมด ลาเต้เย็น').click();
    await button('กลับมาขาย ลาเต้เย็น').waitFor();
    expect(saved('ลาเต้เย็น')).toMatchObject({ isAvailable: false, priceSatang: 6800 });
  });
});

describe('แก้สินค้า', () => {
  const edit = async (price: string) => {
    await button(/^ลาเต้เย็น/).click();
    await field('ราคาขาย (รวม VAT)').fill(price);
  };

  it('มีคนแก้ก่อน เห็นช่องที่ต่าง แล้วบันทึกโดยไม่ทับช่องที่ไม่ได้แก้', async () => {
    const { latte, menu } = fillShop();
    await openCatalog();
    await edit('70');
    api.editProduct(latte.id, { priceSatang: 6800, categoryId: menu });
    await save();
    await dialog().getByText('มีคนแก้สินค้านี้ก่อนคุณบันทึก').waitFor();
    const cells = await dialog().getByRole('row').allInnerTexts();
    expect(cells.slice(1).map((text) => text.split(/\s+/))).toEqual([
      ['หมวด', 'ไม่ได้แก้', 'เมนูแนะนำ'],
      ['ราคาขาย', '70.00', '68.00'],
    ]);
    expect(saved('ลาเต้เย็น')?.priceSatang).toBe(6800);
    await button('กลับไปตรวจแล้วบันทึก').click();
    expect(await field('ราคาขาย (รวม VAT)').inputValue()).toBe('70.00');
    expect(await field('หมวด').inputValue()).toBe(menu);
    await save();
    await page.getByText('บันทึก ลาเต้เย็น แล้ว').waitFor();
    expect(saved('ลาเต้เย็น')).toMatchObject({ priceSatang: 7000, categoryId: menu });
  });

  /** ค้างคำตอบของการแก้ไว้จนกว่าจะเรียกฟังก์ชันที่คืนไป */
  const holdReply = () => {
    let release = () => {};
    const until = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.slowReply = { to: 'PATCH /v1/products', until };
    return () => {
      api.slowReply = null;
      release();
    };
  };

  it('ระหว่างรอผลพิมพ์ทับไม่ได้ ค่าบนจอจึงตรงกับที่บันทึก', async () => {
    fillShop();
    await openCatalog();
    await edit('70');
    const release = holdReply();
    await save();
    await button('กำลังบันทึก').waitFor();
    for (const label of ['ชื่อสินค้า', 'ราคาขาย (รวม VAT)', 'ต้นทุน (คนขายไม่เห็น)', 'หมวด']) {
      expect(await field(label).isDisabled(), label).toBe(true);
    }
    release();
    await page.getByText('บันทึก ลาเต้เย็น แล้ว').waitFor();
  });

  it('ออกระหว่างรอผลแล้วกรอกสินค้าอื่น คำตอบที่มาช้าไม่ปิดหน้านั้น', async () => {
    fillShop();
    await openCatalog();
    await edit('70');
    const release = holdReply();
    await save();
    await page.getByRole('main').getByRole('button', { name: 'สินค้า', exact: true }).click();
    await dialog().getByText('ค่าอาจถูกบันทึกแล้ว').waitFor();
    await button('ออกโดยไม่รอผล').click();
    await button(/^ครัวซองต์เนยสด/).click();
    await field('ราคาขาย (รวม VAT)').fill('80');
    const answered = page.waitForResponse((response) => response.request().method() === 'PATCH');
    release();
    await answered;
    await page.waitForTimeout(300);
    expect(await field('ราคาขาย (รวม VAT)').inputValue()).toBe('80');
    await save();
    await page.getByText('บันทึก ครัวซองต์เนยสด แล้ว').waitFor();
    await priceOf('70').waitFor();
  });

  it('บันทึกเสร็จระหว่างถามว่าจะออก หน้าต่างถามหายไปเอง', async () => {
    fillShop();
    await openCatalog();
    await edit('70');
    const release = holdReply();
    await save();
    await button('พนักงาน').click();
    await dialog().waitFor();
    release();
    await dialog().waitFor({ state: 'detached' });
    await page.getByText('บันทึก ลาเต้เย็น แล้ว').waitFor();
  });

  it('คำตอบหายแล้วอีกคนแก้กลับเป็นค่าเดิม ต้องถามก่อนทับ', async () => {
    const { latte } = fillShop();
    await openCatalog();
    await edit('70');
    api.loseReplyTo = 'PATCH /v1/products';
    await save();
    await page.getByText('เน็ตหลุด').waitFor();
    api.editProduct(latte.id, { priceSatang: 6500 });
    await page.getByText('เน็ตหลุด').waitFor({ state: 'detached', timeout: 15_000 });
    await save();
    await dialog().getByText('มีคนแก้สินค้านี้ก่อนคุณบันทึก').waitFor();
    expect(saved('ลาเต้เย็น')?.priceSatang).toBe(6500);
  });

  it('ทิ้งที่แก้แล้วได้ค่าล่าสุด', async () => {
    const { latte } = fillShop();
    await openCatalog();
    await edit('70');
    api.editProduct(latte.id, { priceSatang: 6800 });
    await save();
    await button('ทิ้งที่แก้ ใช้ค่าล่าสุด').click();
    expect(await field('ราคาขาย (รวม VAT)').inputValue()).toBe('68.00');
    await page.getByRole('main').getByRole('button', { name: 'สินค้า', exact: true }).click();
    await heading('สินค้า').waitFor();
    expect(saved('ลาเต้เย็น')?.priceSatang).toBe(6800);
  });

  it('คนอื่นแค่ตั้งว่าหมดระหว่างแก้ บันทึกได้เลยและยังหมดอยู่', async () => {
    const { latte } = fillShop();
    await openCatalog();
    await edit('70');
    api.editProduct(latte.id, { isAvailable: false });
    await save();
    await page.getByText('บันทึก ลาเต้เย็น แล้ว').waitFor();
    expect(saved('ลาเต้เย็น')).toMatchObject({ priceSatang: 7000, isAvailable: false });
  });

  it('บันทึกสำเร็จแต่คำตอบหาย กดอีกครั้งไม่ขึ้นว่ามีคนแก้', async () => {
    fillShop();
    await openCatalog();
    await edit('70');
    api.loseReplyTo = 'PATCH /v1/products';
    await save();
    await page.getByText('เน็ตหลุด ค่าที่กรอกไว้ยังอยู่').waitFor();
    await page.getByText('เน็ตหลุด').waitFor({ state: 'detached', timeout: 15_000 });
    await save();
    await page.getByText('บันทึก ลาเต้เย็น แล้ว').waitFor();
    expect(saved('ลาเต้เย็น')?.priceSatang).toBe(7000);
  });

  it('อีกคนเลิกขายหรือเลิกใช้หมวดที่เลือก บอกเหตุผลและไม่บันทึก', async () => {
    const { menu } = fillShop();
    await openCatalog();
    await button(/^ลาเต้เย็น/).click();
    await field('หมวด').selectOption('เมนูแนะนำ');
    api.catalog.categories = api.catalog.categories.filter(({ id }) => id !== menu);
    api.overrides.set(
      `PATCH /v1/products/${saved('ลาเต้เย็น')?.id}`,
      FakeApi.refuse(404, 'category_not_found', 'หมวดนี้เลิกใช้แล้ว กรุณาเลือกหมวดใหม่'),
    );
    await save();
    await page.getByRole('alert').getByText('เลือกหมวดใหม่').waitFor();
    await expect.poll(() => field('หมวด').inputValue()).toBe('');
    api.overrides.clear();
    api.catalog.products = [];
    await save();
    await page.getByRole('alert').getByText('สินค้านี้เลิกขายแล้ว').waitFor();
  });

  it('ออกจากหน้าก่อนบันทึก ถามก่อนทิ้งทุกทางออก', async () => {
    fillShop();
    await openCatalog();
    await edit('70');
    const exits = [
      page.getByRole('main').getByRole('button', { name: 'สินค้า', exact: true }),
      button('พนักงาน'),
      button('ออกจากระบบ'),
    ];
    for (const exit of exits) {
      await exit.click();
      await button('อยู่หน้านี้ต่อ').click();
      expect(await field('ราคาขาย (รวม VAT)').inputValue()).toBe('70');
    }
    await exits[0]?.click();
    await button('ทิ้งที่แก้แล้วออก').click();
    await priceOf('65').waitFor();
    expect(patches()).toBe(0);
    await button('พนักงาน').click();
    await heading('พนักงาน').waitFor();
  });
});

describe('หมวด', () => {
  it('เพิ่ม เปลี่ยนชื่อ เลื่อน และเลิกใช้ โดยสินค้าย้ายไปไม่มีหมวด', async () => {
    fillShop();
    await openCatalog();
    await button('จัดการหมวด').click();
    const names = () => page.getByRole('listitem').locator('strong').allInnerTexts();
    await button('เพิ่มหมวด').click();
    await field('ชื่อหมวด').fill('ชา');
    await save();
    await expect.poll(names).toEqual(['กาแฟ', 'เบเกอรี่', 'เมนูแนะนำ', 'ชา']);
    await button('เลื่อนขึ้น เบเกอรี่').click();
    await expect.poll(names).toEqual(['เบเกอรี่', 'กาแฟ', 'เมนูแนะนำ', 'ชา']);

    // คำตอบหายแล้วกดอีกครั้ง ต้องไม่ขึ้นว่ามีคนแก้
    await button('แก้ กาแฟ').click();
    await field('ชื่อหมวด').fill('กาแฟสด');
    api.loseReplyTo = 'PATCH /v1/categories';
    await save();
    await dialog().getByText('ไม่มีเน็ต').waitFor();
    await dialog().getByText('ไม่มีเน็ต').waitFor({ state: 'detached', timeout: 15_000 });
    await save();
    await dialog().waitFor({ state: 'detached' });
    await row('กาแฟสด').getByText('1 สินค้า').waitFor();

    await button('แก้ กาแฟสด').click();
    await button('เลิกใช้หมวดนี้').click();
    await dialog().getByText('สินค้า 1 ตัว').waitFor();
    await button('เลิกใช้').click();
    await expect.poll(names).toEqual(['เบเกอรี่', 'เมนูแนะนำ', 'ชา']);
    await page.getByRole('main').getByRole('button', { name: 'สินค้า', exact: true }).click();
    await row('ลาเต้เย็น').getByText('ไม่มีหมวด').waitFor();
  });

  it('คนอื่นเปลี่ยนชื่อก่อน เห็นชื่อล่าสุดก่อนทับ', async () => {
    const { coffee } = fillShop();
    await openCatalog();
    await button('จัดการหมวด').click();
    await button('แก้ กาแฟ').click();
    await field('ชื่อหมวด').fill('กาแฟสด');
    const category = api.catalog.categories.find(({ id }) => id === coffee);
    if (category) Object.assign(category, { name: 'กาแฟร้อน', rev: 999 });
    await save();
    await dialog().getByText('“กาแฟร้อน”').waitFor();
    expect(category?.name).toBe('กาแฟร้อน');
    await save();
    await dialog().waitFor({ state: 'detached' });
    expect(category?.name).toBe('กาแฟสด');
  });
});

describe('ตัวเลือกเมนู', () => {
  const group = (name: string) => api.catalog.modifierGroups.find((item) => item.name === name);
  const option = (n: number) => field(`ตัวเลือกที่ ${n}`);
  const price = (n: number) => field('บวกเพิ่ม').nth(n - 1);
  const saveGroup = () => button('บันทึกกลุ่ม').click();
  const closed = () => dialog().waitFor({ state: 'detached' });
  const openGroups = async () => {
    await openCatalog();
    await button('ตัวเลือกเมนู').click();
    await heading('ตัวเลือกเมนู').waitFor();
  };

  it('สร้างกลุ่มจากหน้าสินค้าโดยค่าที่กรอกไว้ไม่หาย คำตอบหายแล้วกดซ้ำได้กลุ่มเดียว', async () => {
    fillShop();
    await openCatalog();
    await button(/^ลาเต้เย็น/).click();
    await field('ราคาขาย (รวม VAT)').fill('70');
    expect(await toggle('ขายตามน้ำหนัก').isDisabled()).toBe(true);
    await button('เพิ่มกลุ่มตัวเลือก').click();
    await button('สร้างกลุ่มใหม่').click();
    await saveGroup();
    await dialog().getByText('กรุณาใส่ชื่อกลุ่ม').waitFor();

    await field('ชื่อกลุ่ม').fill('ความหวาน');
    await toggle('ต้องเลือก').click();
    await option(1).fill('หวานน้อย');
    await option(2).fill('หวานปกติ');
    await price(2).fill('x');
    await saveGroup();
    await dialog().getByText('ใส่เป็นตัวเลขไม่เกิน').waitFor();
    await price(2).fill('');
    await field('หน้าขายเลือกไว้ให้').selectOption('หวานปกติ');
    await button('เพิ่มตัวเลือก').click();
    api.loseReplyTo = 'POST /v1/modifier-groups';
    await saveGroup();
    await dialog().getByText('เน็ตหลุด').waitFor();
    await dialog().getByText('เน็ตหลุด').waitFor({ state: 'detached', timeout: 15_000 });
    await saveGroup();
    await closed();
    expect(group('ความหวาน')).toMatchObject({
      minSelect: 1,
      maxSelect: 1,
      modifiers: [
        { name: 'หวานน้อย', priceSatang: 0, isDefault: false },
        { name: 'หวานปกติ', priceSatang: 0, isDefault: true },
      ],
    });
    expect(api.catalog.modifierGroups).toHaveLength(2);

    expect(await field('ราคาขาย (รวม VAT)').inputValue()).toBe('70');
    await button('เลื่อนขึ้น ความหวาน').click();
    await save();
    await page.getByText('บันทึก ลาเต้เย็น แล้ว').waitFor();
    expect(saved('ลาเต้เย็น')).toMatchObject({
      priceSatang: 7000,
      modifierGroupIds: [group('ความหวาน')?.id, group('ขนาด')?.id],
    });
  });

  it('ใช้กลุ่มเดิมกับอีกเมนู แก้ราคาครั้งเดียว แล้วเลิกใช้กลุ่ม', async () => {
    const { size } = fillShop();
    await openCatalog();
    await button(/^ครัวซองต์เนยสด/).click();
    await button('เพิ่มกลุ่มตัวเลือก').click();
    await dialog().getByRole('button', { name: /^ขนาด/ }).click();
    await save();
    await page.getByText('บันทึก ครัวซองต์เนยสด แล้ว').waitFor();

    await button('ตัวเลือกเมนู').click();
    await row('ขนาด').getByText('ใช้กับ 2 เมนู').waitFor();
    await button('แก้ ขนาด').click();
    await dialog().getByText('ใช้กับ 2 เมนู').waitFor();
    await price(2).fill('15.50');
    await button('หมด แก้วเล็ก').click();
    await button('เลื่อนขึ้น แก้วใหญ่').click();
    await toggle('เลือกได้หลายอย่าง').click();
    await saveGroup();
    await closed();
    expect(group('ขนาด')).toMatchObject({
      maxSelect: 20,
      modifiers: [
        { name: 'แก้วใหญ่', priceSatang: 1550, isDefault: false },
        { name: 'แก้วเล็ก', isAvailable: false, isDefault: true },
      ],
    });
    await row('ขนาด').getByText('แก้วใหญ่ +15.50').waitFor();

    await button('แก้ ขนาด').click();
    await button('เลิกใช้กลุ่มนี้').click();
    await dialog().getByText('หายจาก 2 เมนู').waitFor();
    // อีกคนผูกเพิ่มขณะที่หน้ายืนยันเปิดอยู่ ต้องเห็นจำนวนใหม่ก่อน
    api.addProduct({ name: 'ชาเย็น', modifierGroupIds: [size.id] });
    await button('เลิกใช้').click();
    await dialog().getByText('หายจาก 3 เมนู').waitFor();
    await page.getByRole('alert').getByText('ใช้กับ 3 เมนู').waitFor();
    expect(group('ขนาด')).toBeDefined();
    await button('เลิกใช้').click();
    await page.getByText('ยังไม่มีกลุ่มตัวเลือก').waitFor();
    expect(api.catalog.products.some((item) => item.modifierGroupIds.includes(size.id))).toBe(
      false,
    );
  });

  it('มีคนแก้กลุ่มก่อน เห็นสิ่งที่ต่าง แล้วบันทึกโดยไม่ทับตัวเลือกที่ไม่ได้แก้', async () => {
    const { size } = fillShop();
    await openGroups();
    await button('แก้ ขนาด').click();
    await price(2).fill('12');
    api.editModifierGroup(size.id, {
      modifiers: size.modifiers.map((item) => ({
        ...item,
        priceSatang: item.priceSatang + 500,
      })),
    });
    await saveGroup();
    await page.getByText('มีคนแก้กลุ่มนี้ก่อนคุณบันทึก').waitFor();
    const cells = await dialog().getByRole('row').allInnerTexts();
    expect(cells.slice(1).map((text) => text.split('\t').map((cell) => cell.trim()))).toEqual([
      ['แก้วเล็ก', 'ไม่ได้แก้', 'แก้วเล็ก +5.00'],
      ['แก้วใหญ่', 'แก้วใหญ่ +12.00', 'แก้วใหญ่ +15.00'],
    ]);
    await button('กลับไปตรวจแล้วบันทึก').click();
    expect(await price(1).inputValue()).toBe('5.00');
    await saveGroup();
    await closed();
    expect(group('ขนาด')?.modifiers.map((item) => item.priceSatang)).toEqual([500, 1200]);
  });

  it('อีกคนสร้างกลุ่มใหม่ให้สินค้าที่กำลังแก้ เห็นชื่อกลุ่มนั้นและบันทึกโดยกลุ่มยังอยู่', async () => {
    const { latte, size } = fillShop();
    await openCatalog();
    await button(/^ลาเต้เย็น/).click();
    await field('ราคาขาย (รวม VAT)').fill('70');
    const pearl = api.addModifierGroup('ไข่มุก', [['ใส่', 1000]]);
    api.editProduct(latte.id, { modifierGroupIds: [size.id, pearl.id] });
    await save();
    await dialog().getByText('ขนาด, ไข่มุก').waitFor();
    await button('กลับไปตรวจแล้วบันทึก').click();
    await row('ไข่มุก').getByText('ใส่ +10').waitFor();
    expect(await page.getByText('กลุ่มที่เลิกใช้แล้ว').count()).toBe(0);
    await save();
    await page.getByText('บันทึก ลาเต้เย็น แล้ว').waitFor();
    expect(saved('ลาเต้เย็น')).toMatchObject({
      priceSatang: 7000,
      modifierGroupIds: [size.id, pearl.id],
    });
  });

  it('เปิดแก้กลุ่มแล้วเห็นจำนวนเมนูล่าสุด', async () => {
    const { size } = fillShop();
    await openGroups();
    api.addProduct({ name: 'ชาเย็น', modifierGroupIds: [size.id] });
    await button('แก้ ขนาด').click();
    await dialog().getByText('ใช้กับ 2 เมนู').waitFor();
  });

  it('คำตอบของการโหลดที่เริ่มก่อนเลิกใช้มาช้า กลุ่มที่เลิกใช้ไม่กลับมา', async () => {
    fillShop();
    await openGroups();
    let release = () => {};
    const until = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.slowReply = { to: 'GET /v1/catalog', until };
    const loads = () => api.calls.filter((call) => call === 'GET /v1/catalog').length;
    const before = loads();
    await button('แก้ ขนาด').click();
    await expect.poll(loads).toBeGreaterThan(before);
    api.slowReply = null;
    await button('เลิกใช้กลุ่มนี้').click();
    await button('เลิกใช้').click();
    await page.getByText('ยังไม่มีกลุ่มตัวเลือก').waitFor();
    const answered = page.waitForResponse((response) => response.url().endsWith('/v1/catalog'));
    release();
    await answered;
    await page.waitForTimeout(300);
    expect(await row('ขนาด').count()).toBe(0);
  });

  it('การโหลดที่เริ่มทีหลังล้ม คำตอบที่มาช้าของครั้งก่อนยังใช้ได้', async () => {
    const { size } = fillShop();
    await openGroups();
    let release = () => {};
    const until = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.slowReply = { to: 'GET /v1/catalog', until };
    const loads = () => api.calls.filter((call) => call === 'GET /v1/catalog').length;
    api.addProduct({ name: 'ชาเย็น', modifierGroupIds: [size.id] });
    const before = loads();
    await button('แก้ ขนาด').click();
    await expect.poll(loads).toBeGreaterThan(before);
    api.slowReply = null;
    // ครั้งหลังล้มโดยไม่เคยถึงเซิร์ฟเวอร์
    await page.route('**/v1/catalog', (route) => route.abort(), { times: 1 });
    const failed = page.waitForEvent('requestfailed');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await failed;
    release();
    await dialog().getByText('ใช้กับ 2 เมนู').waitFor();
  });

  it('ปิดหน้าต่างก่อนบันทึก ถามก่อนทิ้ง', async () => {
    fillShop();
    await openGroups();
    await button('แก้ ขนาด').click();
    await field('ชื่อกลุ่ม').fill('ไซซ์');
    await button('ปิด').click();
    await button('อยู่หน้านี้ต่อ').click();
    expect(await field('ชื่อกลุ่ม').inputValue()).toBe('ไซซ์');
    await page.keyboard.press('Escape');
    await button('ทิ้งที่แก้แล้วออก').click();
    await closed();
    expect(patches()).toBe(0);
    await button('แก้ ขนาด').click();
    await button('ปิด').click();
    await closed();
  });

  it('อีกคนเลิกใช้กลุ่มที่กำลังผูก บอกให้เอาออก และค่าอื่นยังอยู่', async () => {
    const { size } = fillShop();
    await openCatalog();
    await button(/^ครัวซองต์เนยสด/).click();
    await field('ราคาขาย (รวม VAT)').fill('80');
    await button('เพิ่มกลุ่มตัวเลือก').click();
    await dialog().getByRole('button', { name: /^ขนาด/ }).click();
    api.archiveModifierGroup(size.id);
    await save();
    await page.getByRole('alert').getByText('กรุณาเอาออก').waitFor();
    await button('เอาออก กลุ่มที่เลิกใช้แล้ว').click();
    await save();
    await page.getByText('บันทึก ครัวซองต์เนยสด แล้ว').waitFor();
    expect(saved('ครัวซองต์เนยสด')).toMatchObject({ priceSatang: 8000, modifierGroupIds: [] });
  });
});

describe('ไม่มีเน็ตและสิทธิ์หมดอายุ', () => {
  /** ใส่สินค้าลงเครื่องแทนการดึงจากเซิร์ฟเวอร์ ซึ่งเป็นงาน A4 */
  const fillDevice = async () => {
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
      // กลุ่มตัวเลือกของโซดา
      const row = { rev: 0, archivedAt: null, sortOrder: 1 };
      const [groupId, modifierId] = [crypto.randomUUID(), crypto.randomUUID()];
      const productId = rows.products.find(({ name }) => name === 'โซดา')?.id ?? '';
      await applyPull(database, {
        ...rows,
        shopId,
        shops,
        modifierGroups: [{ ...row, id: groupId, name: 'น้ำแข็ง', minSelect: 0, maxSelect: 1 }],
        modifiers: [
          {
            ...row,
            id: modifierId,
            groupId,
            name: 'ไม่ใส่',
            priceSatang: 0,
            isDefault: false,
            isAvailable: true,
          },
        ],
        productModifierGroups: [{ ...row, productId, groupId }],
      });
      database.close();
    });
  };

  const edit70 = async () => {
    await button(/^ลาเต้เย็น/).click();
    await field('ราคาขาย (รวม VAT)').fill('70');
  };

  it.each([360, 1280])('จอ %i px เครื่องขายดูสินค้าได้แต่แก้ไม่ได้ ต่อเน็ตแล้วใส่ PIN จึงแก้ได้', async (width) => {
    await page.setViewportSize({ width, height: 800 });
    await openDevice();
    await fillDevice();
    await setOnline(false);
    await typePin('482915');
    await button('สินค้า').click();
    await page.getByText('ดูสินค้าได้แต่ยังแก้ไม่ได้').waitFor();
    expect(await button('เพิ่มสินค้า').count()).toBe(0);
    await expectAccessible(page);
    await page.screenshot({ path: `test-results/ui/catalog-${width}-offline-list.png` });
    await button(/^โซดา/).click();
    await heading('โซดา').waitFor();
    expect(await field('ชื่อสินค้า').isDisabled()).toBe(true);
    expect(await field('ต้นทุน').inputValue()).toBe('ดูได้เมื่อมีเน็ต');
    await row('น้ำแข็ง').getByText('ไม่ใส่').waitFor();
    expect(await button('บันทึก').getAttribute('aria-disabled')).toBe('true');
    await expectAccessible(page);
    await page.screenshot({
      path: `test-results/ui/catalog-${width}-offline-form.png`,
      fullPage: true,
    });
    await page.getByRole('main').getByRole('button', { name: 'สินค้า', exact: true }).click();

    fillShop();
    await setOnline(true);
    await field('PIN 6 หลักของ เจ้าของสมมติ').fill('111111');
    await button('ยืนยัน').click();
    await dialog().getByText('PIN ไม่ถูกต้อง').waitFor();
    await field('PIN 6 หลักของ เจ้าของสมมติ').fill('482915');
    await button('ยืนยัน').click();
    await button('ตั้งว่าหมด ลาเต้เย็น').waitFor();
    await button('พนักงาน').waitFor();
  });

  it('มือถือเจ้าของที่ไม่ได้จับคู่ บอกให้ต่อเน็ตก่อน แล้วเปิดเองเมื่อเน็ตกลับมา', async () => {
    fillShop();
    api.signInAs('otp');
    await page.goto(web.origin);
    await heading('เครื่องขาย').waitFor();
    await setOnline(false);
    await button('สินค้า').click();
    await page.getByText('เครื่องนี้ไม่มีข้อมูลสินค้าเก็บไว้').waitFor();
    await setOnline(true);
    await row('ลาเต้เย็น').waitFor();
  });

  it('เน็ตหลุดขณะกรอก พิมพ์ต่อได้และบันทึกได้เมื่อเน็ตกลับมา', async () => {
    fillShop();
    await openCatalog();
    await button(/^ลาเต้เย็น/).click();
    await setOnline(false);
    await field('ราคาขาย (รวม VAT)').fill('70');
    await page.getByText('บันทึกได้เมื่อมีเน็ต').waitFor();
    expect(await button('บันทึก').getAttribute('aria-disabled')).toBe('true');
    await setOnline(true);
    await page.getByText('บันทึกได้เมื่อมีเน็ต').waitFor({ state: 'detached' });
    await save();
    await page.getByText('บันทึก ลาเต้เย็น แล้ว').waitFor();
    expect(saved('ลาเต้เย็น')?.priceSatang).toBe(7000);
  });

  it('PIN หมดอายุขณะกรอก ใส่ใหม่แล้วบันทึกค่าที่กรอกไว้ต่อ', async () => {
    fillShop();
    await openDevice();
    await typePin('482915');
    await button('สินค้า').click();
    await button(/^ลาเต้เย็น/).click();
    await field('ราคาขาย (รวม VAT)').fill('70');
    api.me.owner = null;
    await save();
    await dialog().getByText('ยืนยันว่าเป็นเจ้าของ').waitFor();
    await button('ปิด').click();
    expect(await field('ราคาขาย (รวม VAT)').inputValue()).toBe('70');
    await save();
    api.syncCalls.length = 0;
    await field('PIN 6 หลักของ เจ้าของสมมติ').fill('482915');
    await button('ยืนยัน').click();
    await page.getByText('บันทึก ลาเต้เย็น แล้ว').waitFor();
    // เครื่องนี้ดึงสินค้าที่เพิ่งแก้ทันที หน้าขายจึงไม่ต้องรอ
    await expect.poll(() => api.syncCalls).toContain('GET /v1/sync/pull');
    expect(saved('ลาเต้เย็น')?.priceSatang).toBe(7000);
  });

  it('SMS หมดอายุแล้วยืนยันด้วยเบอร์ของอีกร้าน สินค้าไม่ถูกบันทึกลงร้านนั้น', async () => {
    fillShop();
    await openCatalog();
    await button('เพิ่มสินค้า').click();
    await field('ชื่อสินค้า').fill('ของร้านแรก');
    await field('ราคาขาย (รวม VAT)').fill('1');
    api.me.owner = null;
    await save();
    await field('เบอร์โทร').fill('0812345678');
    await button('ส่งรหัสทาง SMS').click();
    await field('รหัสจาก SMS').fill(smsCode);
    const otherShop = { id: '00000000-0000-4000-8000-000000000099', name: 'อีกร้าน' };
    api.overrides.set('GET /v1/me', {
      json: {
        device: null,
        owner: { method: 'otp', expiresAt: new Date().toISOString(), shop: otherShop },
      },
    });
    await button('ไปต่อ').click();
    await page.getByText('อีกร้าน', { exact: true }).waitFor();
    expect(api.calls.filter((call) => call === 'POST /v1/products')).toHaveLength(1);
    expect(saved('ของร้านแรก')).toBeUndefined();
    // ฟอร์มของร้านแรกต้องไม่ค้างอยู่ใต้ชื่อร้านใหม่
    await field('ชื่อสินค้า').waitFor({ state: 'detached' });
  });

  it('ยืนยันด้วยเบอร์อีกร้านแล้วตรวจร้านไม่สำเร็จ ยังไม่ส่งอะไรจนกว่าจะรู้ว่าเป็นร้านไหน', async () => {
    fillShop();
    await openCatalog();
    await edit70();
    api.me.owner = null;
    await save();
    await field('เบอร์โทร').fill('0812345678');
    await button('ส่งรหัสทาง SMS').click();
    await field('รหัสจาก SMS').fill(smsCode);
    api.overrides.set('GET /v1/me', FakeApi.refuse(500, 'internal', 'ระบบขัดข้อง'));
    const before = patches();
    await button('ไปต่อ').click();
    await dialog().waitFor({ state: 'detached' });
    await page.getByText('เน็ตหลุด ค่าที่กรอกไว้ยังอยู่').waitFor();
    expect(patches()).toBe(before);
    expect(await field('ราคาขาย (รวม VAT)').inputValue()).toBe('70');

    const otherShop = { id: '00000000-0000-4000-8000-000000000099', name: 'อีกร้าน' };
    api.overrides.set('GET /v1/me', {
      json: {
        device: null,
        owner: { method: 'otp', expiresAt: new Date().toISOString(), shop: otherShop },
      },
    });
    await page.getByText('อีกร้าน', { exact: true }).waitFor({ timeout: 15_000 });
    expect(patches()).toBe(before);
  });

  it('ปิดช่อง PIN หลังต่อเน็ต สินค้าจากในเครื่องยังดูได้อย่างเดียว', async () => {
    await openDevice();
    await fillDevice();
    await setOnline(false);
    await typePin('482915');
    await button('สินค้า').click();
    await button(/^โซดา/).click();
    await setOnline(true);
    await dialog().waitFor();
    await button('ปิด').click();
    await page.getByText('จึงดูได้อย่างเดียว').waitFor();
    expect(await field('ราคาขาย (รวม VAT)').isDisabled()).toBe(true);
    expect(await field('ต้นทุน').inputValue()).toBe('ดูได้เมื่อมีเน็ต');
    expect(await button('บันทึก').getAttribute('aria-disabled')).toBe('true');
    await expectAccessible(page);
    await button('โหลดค่าล่าสุด').click();
    await field('PIN 6 หลักของ เจ้าของสมมติ').waitFor();
  });

  it('เครื่องถูกถอดขณะกรอก บอกว่าถูกถอดแทนการขอ PIN', async () => {
    fillShop();
    await openDevice();
    await typePin('482915');
    await button('สินค้า').click();
    await edit70();
    api.me.owner = null;
    if (api.me.device) api.me.device.status = 'revoked';
    await save();
    await heading('เครื่องนี้ถูกถอดออกจากร้านแล้ว').waitFor();
  });

  it('คนขายดูสินค้าได้แต่ไม่มีทางแก้ และไม่ถามรายการของเจ้าของ', async () => {
    api.staff.push({
      id: '00000000-0000-4000-8000-000000000012',
      name: 'ฝน',
      role: 'cashier',
      pin: '7316',
    });
    await openDevice();
    await button(/^ฝน/).click();
    await typePin('7316');
    await page.getByText('จุดคิดเงิน 1: ฝน (คนขาย)').waitFor();
    await button('สินค้า').click();
    await heading('สินค้า').waitFor();
    for (const name of ['เพิ่มสินค้า', 'จัดการหมวด', 'ตัวเลือกเมนู']) {
      expect(await button(name).count(), name).toBe(0);
    }
    expect(api.calls).not.toContain('GET /v1/catalog');
  });
});

describe.each([
  [360, 'normal'],
  [360, 'large'],
  [600, 'normal'],
  [600, 'large'],
  [960, 'large'],
  [1280, 'normal'],
] as const)('จอกว้าง %i px ตัวหนังสือ %s', (width, textSize) => {
  it('ทุกหน้าไม่ล้นและผ่านตัวตรวจการเข้าถึง', async () => {
    const { latte, size } = fillShop();
    await page.setViewportSize({ width, height: 800 });
    const look = async (name: string) => {
      await page.evaluate(() => document.fonts.ready);
      await expectAccessible(page);
      const path = `test-results/ui/catalog-${width}-${textSize}-${name}.png`;
      await page.screenshot({ path, fullPage: name !== 'conflict' });
    };
    await openCatalog();
    await row('ลาเต้เย็น').waitFor();
    await page.evaluate((value) => {
      document.documentElement.dataset.textSize = value;
    }, textSize);
    await look('list');
    await button('จัดการหมวด').click();
    await look('categories');
    await button('แก้ กาแฟ').click();
    await look('edit-category');
    await button('เลิกใช้หมวดนี้').click();
    await look('archive-category');
    await button('ปิด').click();
    await page.getByRole('main').getByRole('button', { name: 'สินค้า', exact: true }).click();

    await button('ตัวเลือกเมนู').click();
    await look('modifiers');
    await button('แก้ ขนาด').click();
    await look('edit-modifiers');
    await field('ชื่อกลุ่ม').fill('ขนาดแก้วเครื่องดื่มเย็น');
    api.editModifierGroup(size.id, { maxSelect: 20 });
    await button('บันทึกกลุ่ม').click();
    await page.getByText('มีคนแก้กลุ่มนี้ก่อนคุณบันทึก').waitFor();
    await look('modifiers-conflict');
    await button('ทิ้งที่แก้ ใช้ค่าล่าสุด').click();
    await button('เลิกใช้กลุ่มนี้').click();
    await look('archive-modifiers');
    await button('ปิด').last().click();
    await button('ปิด').click();
    await page.getByRole('main').getByRole('button', { name: 'สินค้า', exact: true }).click();

    await button('เพิ่มสินค้า').click();
    await save();
    await look('new-errors');
    await page.getByRole('main').getByRole('button', { name: 'สินค้า', exact: true }).click();

    await button(/^ลาเต้เย็น/).click();
    await look('form');
    await button('เลิกขายสินค้านี้').click();
    await look('archive-product');
    await button('ปิด').click();
    await field('ราคาขาย (รวม VAT)').fill('70');
    await button('พนักงาน').click();
    await look('leave');
    await button('อยู่หน้านี้ต่อ').click();
    api.editProduct(latte.id, { priceSatang: 6800, name: 'ลาเต้เย็นแก้วใหญ่พิเศษใส่นมข้น' });
    await save();
    await dialog().waitFor();
    await look('conflict');
    await button('กลับไปตรวจแล้วบันทึก').click();
    await setOnline(false);
    await page.getByText('เน็ตหลุด ค่าที่กรอกไว้ยังอยู่').waitFor();
    await look('lost-connection');
  });
});
