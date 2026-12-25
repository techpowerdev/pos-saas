import { readFile } from 'node:fs/promises';
import { MAX_PRODUCTS } from '@pos/core';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { FakeApi } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';
import { xlsx } from './xlsx.ts';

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
  api.catalog.vatRegistered = true;
  api.signInAs('otp');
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
const heading = (name: string | RegExp) => page.getByRole('heading', { name });
const back = (name: string) => page.locator('header').getByRole('button', { name, exact: true });
const dialog = () => page.getByRole('dialog');
const row = (text: string) => page.getByRole('listitem').filter({ hasText: text });
const total = (label: string) =>
  page.locator('dl > div').filter({ hasText: label }).locator('dd').textContent();
const names = () => api.catalog.products.map(({ name }) => name).sort();
const imports = () => api.calls.filter((call) => call === 'POST /v1/product-imports').length;

async function openImport() {
  await page.goto(web.origin);
  await button('สินค้า').click();
  await button('นำเข้าจาก Excel').click();
  await heading('นำเข้าจาก Excel').waitFor();
}
const choose = (buffer: Buffer, name = 'สต๊อกร้าน.xlsx') =>
  page.locator('input[type=file]').setInputFiles({
    name,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer,
  });

/** หัวตารางอยู่แถวที่ 3 ของแผ่นที่สอง */
const shopFile = () =>
  xlsx(
    ['ปก', [['ร้านสมมติ']]],
    [
      'สินค้า',
      [
        ['รายการสินค้าเดือนนี้'],
        [],
        ['ลำดับ', 'รายการ', 'ราคา/หน่วย', 'Barcode', 'กลุ่ม', 'จำนวน', 'หน่วย', 'ภาษี'],
        [1, 'น้ำปลาแท้ 700 มล.', 19.989999999999998, '0012345678905', 'เครื่องปรุง', 24, 'ขวด', null],
        [2, 'ข้าวสารหอมมะลิถุงใหญ่พิเศษจากทุ่งกุลา', 42, null, 'ของแห้ง', 35.5, 'กก.', null],
        [3, 'ไข่ไก่', 4.5, null, 'ของแห้ง', null, 'ฟอง', 'ยกเว้น'],
        [4, 'แปรงสีฟัน', null, null, null, null, null, null],
        [5, 'ลูกอมรสมะนาว', 'สิบบาท', null, 'ขนม', 40, null, null],
        [6, 'น้ำส้มสายชู', 15, '12345678905', null, null, null, null],
        [7, 'แชมพู', 89.5, 12_345_678_912, null, null, null, 'บางส่วน'],
        [8, 'สบู่', 20, 12_345_678_929, null, null, null, null],
        [9, 'ลาเต้', 99, null, null, null, null, null],
      ],
    ],
  );

it('ทั้งขั้นตอนที่จอ 360, 600 และ 1280 px ทั้งตัวหนังสือปกติและใหญ่ ไม่ล้นและผ่านตัวตรวจ', async () => {
  const everySize = async () => {
    for (const width of [360, 600, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      for (const size of ['', '150%']) {
        await page.evaluate((value) => {
          document.documentElement.style.fontSize = value;
        }, size);
        await expectAccessible(page);
      }
    }
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '';
    });
  };
  api.addProduct({ name: 'ลาเต้', priceSatang: 6500 });
  await openImport();
  await everySize();
  await choose(shopFile());
  await heading('จับคู่คอลัมน์').waitFor();
  await everySize();
  await button('ตรวจรายการ').click();
  await everySize();
  await button('แก้แถว 8').click();
  await everySize();
  await button('ปิด').click();
  await button(/^นำเข้า 5 ตัว/).click();
  await heading('นำเข้าแล้ว').waitFor();
  await everySize();
}, 120_000);

it('จับคู่ให้เอง ตรวจ แก้แถวที่ผิด แล้วนำเข้าครบทุกค่า', async () => {
  const latte = api.addProduct({ name: 'ลาเต้', priceSatang: 6500 });
  await openImport();
  await choose(shopFile());
  await heading('จับคู่คอลัมน์').waitFor();
  expect(await field('แผ่นงาน').inputValue()).toBe('1');
  expect(await field('หัวตารางอยู่แถวที่').inputValue()).toBe('2');
  await page.getByText('ได้ 9 แถว').waitFor();
  await page.getByText('ตัวอย่าง: น้ำปลาแท้ 700 มล., ข้าวสาร').waitFor();
  await button('ตรวจรายการ').click();

  // แถว 9 ใช้เลขเดียวกับแถว 4 แต่ขาดเลข 0 จึงเป็นคนละเลข ไม่เดาให้
  expect([await total('สินค้าใหม่'), await total('ข้าม'), await total('ต้องแก้')]).toEqual([
    '5',
    '1',
    '3',
  ]);
  await row('แถว 7: แปรงสีฟัน').getByText('ไม่มีราคาขาย').waitFor();
  await row('แถว 8: ลูกอมรสมะนาว').getByText('“สิบบาท”').waitFor();
  await row('แถว 10: แชมพู').getByText('เลือกว่ามี VAT หรือยกเว้น').waitFor();
  await heading('บาร์โค้ดอาจขาดเลข 0 ข้างหน้า 1 แถว').waitFor();
  await page.getByText('สร้างหมวดใหม่ 2 หมวด: เครื่องปรุง, ของแห้ง').waitFor();
  await page.getByText('ขายตามน้ำหนัก 1 ตัว').waitFor();
  await page.getByText('มี VAT 4 ตัว ยกเว้น 1 ตัว').waitFor();
  expect(imports(), 'ตรวจแล้วยังไม่มีอะไรถูกบันทึก').toBe(0);

  await button('แก้แถว 8').click();
  await field('ราคาขาย (รวม VAT)').fill('สิบ');
  await button('ใช้ค่านี้').click();
  await dialog().getByText('ใส่เป็นตัวเลขไม่เกิน').waitFor();
  await field('ราคาขาย (รวม VAT)').fill('10');
  await button('ใช้ค่านี้').click();
  await button('แก้แถว 10').click();
  await field('VAT').selectOption('มี VAT');
  await field('บาร์โค้ด').fill('012345678905');
  await button('ใช้ค่านี้').click();
  await dialog().getByText('บาร์โค้ดซ้ำกับแถว 4 น้ำปลาแท้').waitFor();
  await field('บาร์โค้ด').fill('012345678912');
  await button('ใช้ค่านี้').click();
  await button('แก้แถว 7').click();
  await button('ไม่นำเข้าแถวนี้').click();
  expect(await total('ต้องแก้')).toBe('0');

  await button('นำเข้า 7 ตัว').click();
  await heading('นำเข้าแล้ว').waitFor();
  const { products, categories } = api.catalog;
  const saved = (name: string) => products.find((product) => product.name.startsWith(name));
  const categoryOf = (name: string) =>
    categories.find(({ id }) => id === saved(name)?.categoryId)?.name;
  expect(saved('น้ำปลา')).toMatchObject({
    priceSatang: 1999,
    barcodes: ['0012345678905'],
    unitName: 'ขวด',
    trackStock: true,
    onHandMilli: 24_000,
  });
  expect(saved('ข้าวสาร')).toMatchObject({ sellBy: 'weight', onHandMilli: 35_500 });
  expect(saved('ไข่ไก่')).toMatchObject({ taxCategory: 'exempt', trackStock: false });
  expect(saved('ลูกอม')).toMatchObject({ priceSatang: 1000, onHandMilli: 40_000 });
  expect([categoryOf('ลูกอม'), categoryOf('ไข่ไก่')]).toEqual(['ขนม', 'ของแห้ง']);
  expect(saved('ลาเต้')).toEqual(latte);
  expect(products).toHaveLength(8);

  await button('ไปหน้าสินค้า').click();
  await row('ลูกอมรสมะนาว').waitFor();
});

it('แถวที่ยังผิดไม่ขวางแถวอื่น และแก้แล้วนำเข้าเพิ่มจากหน้าเดิมได้', async () => {
  await openImport();
  await choose(
    xlsx([
      'a',
      [
        ['ชื่อ', 'ราคา', 'รหัสสินค้า'],
        ['ก', 5, 'S1'],
        ['ข', 6, 'S1'],
      ],
    ]),
  );
  await button('ตรวจรายการ').click();
  await button('นำเข้า 1 ตัว').click();
  await heading('นำเข้าแล้ว').waitFor();
  await row('แถว 3: ข').getByText('รหัสสินค้าซ้ำกับแถว 2 ก').waitFor();
  await button('แก้แถว 3').click();
  await field('รหัสสินค้า').fill('S2');
  await button('ใช้ค่านี้').click();
  await button('นำเข้า 1 ตัว').click();
  await page.getByText('นำเข้าแล้ว 2 ตัว').waitFor();
  expect(names()).toEqual(['ก', 'ข']);
});

it('นำเข้าไฟล์เดิมซ้ำ ไม่มีอะไรให้นำเข้า และราคาเดิมไม่เปลี่ยน', async () => {
  const file = (price: number) =>
    xlsx([
      'a',
      [
        ['ชื่อ', 'ราคา'],
        ['ชาไทย', price],
      ],
    ]);
  await openImport();
  await choose(file(45));
  await button('ตรวจรายการ').click();
  await button('นำเข้า 1 ตัว').click();
  await button('ไปหน้าสินค้า').click();
  await button('นำเข้าจาก Excel').click();
  await choose(file(99));
  await button('ตรวจรายการ').click();
  await row('ตรงกับ ชาไทย').waitFor();
  await page.getByText('ไม่มีสินค้าใหม่ให้นำเข้า').waitFor();
  expect(await button('นำเข้า 0 ตัว').getAttribute('aria-disabled')).toBe('true');
  expect(api.catalog.products.map(({ priceSatang }) => priceSatang)).toEqual([4500]);
});

it('คำตอบหายหลังส่ง ล็อกรายการไว้ ส่งชุดเดิมซ้ำ และสินค้าไม่ซ้ำ', async () => {
  await openImport();
  await choose(shopFile());
  await button('ตรวจรายการ').click();
  api.loseReplyTo = 'POST /v1/product-imports';
  await button('นำเข้า 6 ตัว').click();
  await page.getByText('ยังไม่รู้ว่านำเข้าสำเร็จหรือไม่').waitFor();
  expect(await button(/^แก้แถว/).count()).toBe(0);
  expect(await total('สินค้าใหม่'), 'จอยังตรงกับชุดที่ส่ง').toBe('6');
  await back('สินค้า').click();
  await dialog().getByText('ส่งค่าไปแล้วแต่ยังไม่รู้ผล').waitFor();
  await button('อยู่หน้านี้ต่อ').click();

  await button('ลองนำเข้าอีกครั้ง').click();
  await heading('นำเข้าแล้ว').waitFor();
  expect([imports(), api.imports.size, api.catalog.products.length]).toEqual([2, 1, 6]);
});

it('ไม่มีเน็ตก่อนส่ง ตรวจและแก้ต่อได้ แต่กดนำเข้าไม่ได้', async () => {
  await openImport();
  // ตัวอ่านไฟล์มากับแอปที่ติดตั้งแล้ว ในชุดทดสอบนี้จึงเปิดไฟล์ก่อนตัดเน็ต
  await choose(shopFile());
  await heading('จับคู่คอลัมน์').waitFor();
  api.online = false;
  await context.setOffline(true);
  await button('ตรวจรายการ').click();
  await page.getByText('นำเข้าได้เมื่อมีเน็ต').waitFor();
  expect(await button('นำเข้า 6 ตัว').getAttribute('aria-disabled')).toBe('true');
  await button('แก้แถว 7').click();
  await field('ราคาขาย (รวม VAT)').fill('25');
  await button('ใช้ค่านี้').click();
  api.online = true;
  await context.setOffline(false);
  await button('นำเข้า 7 ตัว').click();
  await heading('นำเข้าแล้ว').waitFor();
});

it('มีคนเพิ่มสินค้าเดียวกันก่อนกด โหลดใหม่ ตรวจใหม่ แล้วนำเข้าตัวที่เหลือได้', async () => {
  await openImport();
  await choose(shopFile());
  await button('ตรวจรายการ').click();
  api.addProduct({ name: 'ไข่ไก่', priceSatang: 500 });
  api.overrides.set(
    'POST /v1/product-imports',
    FakeApi.refuse(409, 'import_conflict', 'มีคนแก้สินค้าหรือหมวดก่อนคุณกดนำเข้า'),
  );
  await button('นำเข้า 6 ตัว').click();
  await page.getByText('มีคนแก้สินค้าหรือหมวดก่อนคุณ').waitFor();
  await row('ตรงกับ ไข่ไก่').waitFor();
  api.overrides.clear();
  await button('นำเข้า 5 ตัว').click();
  await heading('นำเข้าแล้ว').waitFor();
  expect(names().filter((name) => name === 'ไข่ไก่')).toHaveLength(1);
});

it('เลือกคอลัมน์เองเมื่อเดาไม่ได้ และบอกว่าขาดช่องไหน', async () => {
  await openImport();
  await choose(
    xlsx([
      'a',
      [
        ['x', 'y'],
        ['ก', 5],
        ['ข', 6],
      ],
    ]),
  );
  await page.getByText('เลือกคอลัมน์ของชื่อสินค้าและราคาขาย').waitFor();
  expect(await button('ตรวจรายการ').getAttribute('aria-disabled')).toBe('true');
  await field('ชื่อสินค้า (ต้องมี)').selectOption('A: x');
  await field('ราคาขาย (รวม VAT) (ต้องมี)').selectOption('A: x');
  expect(await field('ชื่อสินค้า (ต้องมี)').inputValue(), 'คอลัมน์หนึ่งใช้ได้ช่องเดียว').toBe('none');
  await field('ชื่อสินค้า (ต้องมี)').selectOption('A: x');
  await field('ราคาขาย (รวม VAT) (ต้องมี)').selectOption('B: y');
  await button('ตรวจรายการ').click();
  expect(await total('สินค้าใหม่')).toBe('2');
  await back('จับคู่').click();
  expect(await field('ราคาขาย (รวม VAT) (ต้องมี)').inputValue(), 'ค่าที่จับคู่ไว้ยังอยู่').toBe('1');
  await back('เลือกไฟล์').click();
  await back('สินค้า').click();
  await dialog().getByText('ยังไม่ได้บันทึก').waitFor();
});

it('ไม่เลือกราคาที่ไม่รวม VAT ให้เอง และเตือนถ้าผู้ใช้เลือก', async () => {
  await openImport();
  const header = ['ชื่อ', 'ราคา (ไม่รวม VAT)', 'ราคา (รวม VAT)'];
  await choose(xlsx(['a', [header, ['ก', 100, 107]]]));
  const price = field('ราคาขาย (รวม VAT) (ต้องมี)');
  await price.waitFor();
  expect(await price.inputValue()).toBe('2');
  const warning = page.getByText('คอลัมน์ราคาที่เลือกยังไม่รวม VAT');
  expect(await warning.count()).toBe(0);
  await price.selectOption('1');
  await warning.waitFor();
  await expectAccessible(page);
});

it('ร้านที่ไม่จด VAT ไม่เห็นช่อง VAT แม้ไฟล์มีคอลัมน์นี้', async () => {
  api.catalog.vatRegistered = false;
  await openImport();
  await choose(
    xlsx([
      'a',
      [
        ['ชื่อ', 'ราคา', 'VAT'],
        ['ก', null, 'มี'],
      ],
    ]),
  );
  await heading('จับคู่คอลัมน์').waitFor();
  expect(await field('VAT').count()).toBe(0);
  await button('ตรวจรายการ').click();
  await button('แก้แถว 2').click();
  await dialog().waitFor();
  expect(await field('VAT').count()).toBe(0);
});

it('ไฟล์ที่เปิดไม่ได้บอกสาเหตุ แล้วเลือกไฟล์ใหม่ได้ และไฟล์ตัวอย่างดาวน์โหลดมาใช้ได้', async () => {
  await openImport();
  await choose(Buffer.from('ชื่อ,ราคา\nก,5'), 'สินค้า.csv');
  await page.getByText('ไฟล์นี้ไม่ใช่ .xlsx').waitFor();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    button('ดาวน์โหลดไฟล์ตัวอย่าง').click(),
  ]);
  expect(download.suggestedFilename()).toBe('product-import.xlsx');
  await choose(await readFile(await download.path()));
  await page.getByText('ไม่มีแถวสินค้าใต้หัวตาราง').waitFor();
});

it('5,000 แถวตรวจเสร็จใน 3 วินาทีนับจากเลือกไฟล์', async () => {
  const rows = Array.from({ length: MAX_PRODUCTS }, (_, n) => [
    `สินค้าทดสอบขนาดบรรจุ 500 กรัม ${n}`,
    n % 100 === 0 ? 'ผิด' : n / 100,
    String(8_850_000_000_000 + n),
    `หมวด ${n % 50}`,
    n,
    1.5,
    'ชิ้น',
    `SKU-${n}`,
  ]);
  const header = ['ชื่อสินค้า', 'ราคา', 'บาร์โค้ด', 'หมวด', 'คงเหลือ', 'ต้นทุน', 'หน่วย', 'รหัสสินค้า'];
  const file = xlsx(['a', [header, ...rows]]);
  await openImport();
  const started = performance.now();
  await choose(file);
  await button('ตรวจรายการ').click();
  await heading('สินค้าใหม่ 4,950 ตัว').waitFor();
  const seconds = (performance.now() - started) / 1000;
  console.log(`ตรวจ ${MAX_PRODUCTS} แถวใน ${seconds.toFixed(1)} วินาที`);
  expect(seconds).toBeLessThan(3);
});
