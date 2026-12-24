import axe from 'axe-core';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ShowShop } from '../../apps/web/src/sale-test.tsx';
import { expectAccessible, startSaleTest } from './web.ts';

declare global {
  /** รหัสที่ตัวอ่านบาร์โค้ดจำลองเห็นในภาพตอนนี้ */
  var visibleCodes: string[];
  var showShop: ShowShop;
}

let web: Awaited<ReturnType<typeof startSaleTest>>;
let browser: Browser;
let page: Page;
const pageErrors: Error[] = [];

beforeAll(async () => {
  web = await startSaleTest('sale-test');
  browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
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

async function open(query = ''): Promise<void> {
  await page.goto(`${web.url}${query}`);
  await search().waitFor();
}

const button = (name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const dialog = (name: string) => page.getByRole('dialog', { name, exact: true });
const search = () => page.getByRole('textbox', { name: 'ค้นหาสินค้า' });
const tiles = () => page.getByRole('region', { name: 'สินค้า' }).locator('[class*="grid"] button');
const tile = (name: string) => tiles().filter({ hasText: name });
const bill = () => page.getByRole('region', { name: 'บิล' });
/** แต่ละแถวเป็น ชื่อ ยอด จำนวน */
const lines = () =>
  bill()
    .getByRole('listitem')
    .evaluateAll((items) =>
      // biome-ignore lint/performance/useDomNodeTextContent: ต้องการข้อความแยกบรรทัดตามที่เห็นบนจอ
      items.map((item) => (item as HTMLElement).innerText.split('\n').filter(Boolean).join(' ')),
    );
const scan = async (code: string) => {
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
};
const pay = (total: string | RegExp) =>
  button(typeof total === 'string' ? `รับเงิน ${total}` : /^รับเงิน/);

const breakSaving = () =>
  page.evaluate(() => {
    const { put } = IDBObjectStore.prototype;
    Object.assign(globalThis, {
      repairSaving: () => {
        IDBObjectStore.prototype.put = put;
      },
    });
    IDBObjectStore.prototype.put = () => {
      throw new DOMException('', 'QuotaExceededError');
    };
  });
const repairSaving = () =>
  page.evaluate(() => (globalThis as unknown as { repairSaving(): void }).repairSaving());

describe('ใส่และแก้บิล', () => {
  beforeEach(() => open());

  it('แตะซ้ำเพิ่มในแถวเดิม แล้วยอดกับ VAT ตรงกับสูตรกลาง', async () => {
    await tile('ชาเขียวขวด').click();
    await tile('ไข่ไก่').click();
    await tile('ชาเขียวขวด').click();
    expect(await lines()).toEqual(['ชาเขียวขวด 40.00 2', 'ไข่ไก่ (ฟอง) 5.00 1 ยกเว้น VAT']);
    await pay('45.00').waitFor();
    // 40 × 7 ÷ 107 โดยไม่นับสินค้ายกเว้น
    await bill().getByText('VAT 7% รวมในราคาแล้ว').waitFor();
    await bill().getByText('2.62', { exact: true }).waitFor();
    expect(await tile('ชาเขียวขวด').innerText()).toContain('2');
  });

  it('แก้จำนวน ลบ และย้อนกลับได้ที่ตำแหน่งและจำนวนเดิม', async () => {
    for (const name of ['โซดา', 'ปลาเส้น', 'สบู่ก้อน']) await tile(name).click();
    await button('เพิ่มจำนวน ปลาเส้น').click();
    const before = await lines();
    await button('ลบ ปลาเส้น').click();
    expect(await lines()).toEqual(['โซดา 12.00 1', 'สบู่ก้อน 18.00 1']);
    await button('ย้อนกลับ').click();
    expect(await lines()).toEqual(before);
    expect(await button('ย้อนกลับ').count()).toBe(0);
  });

  it('ขายต่อหลังลบแล้ว ปุ่มย้อนกลับหายไป จึงไม่ทับของที่เพิ่ม', async () => {
    await tile('โซดา').click();
    await button('ลบ โซดา').click();
    await tile('ปลาเส้น').click();
    expect(await button('ย้อนกลับ').count()).toBe(0);
    expect(await lines()).toEqual(['ปลาเส้น 10.00 1']);
  });

  it('ใส่น้ำหนักเป็นกรัม และแยกแถวทุกครั้ง', async () => {
    for (const digits of ['850', '1200']) {
      await tile('กล้วยน้ำว้า').click();
      for (const digit of digits) {
        await dialog('กล้วยน้ำว้า').getByRole('button', { name: digit, exact: true }).click();
      }
      await dialog('กล้วยน้ำว้า').getByRole('button', { name: /^ใส่บิล/ }).click();
    }
    expect(await lines()).toEqual([
      'กล้วยน้ำว้า 29.75 0.850 กก. ยกเว้น VAT',
      'กล้วยน้ำว้า 42.00 1.200 กก. ยกเว้น VAT',
    ]);
  });

  it('บิลยาวเกินจอ เลื่อนให้เห็นแถวที่เพิ่งใส่', async () => {
    const names = ['น้ำดื่ม', 'โซดา', 'ชาเขียวขวด', 'นมกล่องจืด', 'มันฝรั่งทอด', 'ปลาเส้น', 'สบู่ก้อน'];
    for (const name of names) {
      await tile(name).click();
      await expect
        .poll(async () => {
          const row = await bill().getByRole('listitem').last().boundingBox();
          const button = await pay(/./).boundingBox();
          return (row?.y ?? 0) + (row?.height ?? 0) < (button?.y ?? 0);
        })
        .toBe(true);
    }
    expect(await lines()).toHaveLength(names.length);
  });

  it('สินค้าหมดชั่วคราวเห็นแต่ใส่บิลไม่ได้', async () => {
    await tile('น้ำส้มคั้น').click({ force: true });
    expect(await tile('น้ำส้มคั้น').getAttribute('aria-disabled')).toBe('true');
    expect(await lines()).toEqual([]);
    expect(await pay('0.00').getAttribute('aria-disabled')).toBe('true');
  });

  it('ค้นหาทุกหมวด ล้างคำค้น และเลือกหมวดได้', async () => {
    await button('ขนม').click();
    expect(await tiles().count()).toBe(2);
    await search().fill('tea-0');
    await tile('ชาเขียวขวด').waitFor();
    expect(await tiles().count()).toBe(1);
    expect(await button('ทั้งหมด').getAttribute('aria-pressed')).toBe('true');
    await search().fill('ไม่มีสินค้านี้');
    await button('ล้างคำค้น').click();
    await tile('ปลาเส้น').waitFor();
    expect(await search().evaluate((input) => input === document.activeElement)).toBe(true);
  });
});

describe('เครื่องสแกน', () => {
  beforeEach(() => open());

  it('ใช้ได้ทั้งตอนไม่ได้โฟกัสช่องใด และตอนโฟกัสปุ่ม โดยไม่กดปุ่มนั้น', async () => {
    await scan('8850000000013');
    await tile('โซดา').click();
    await scan('8850000000013');
    await bill().getByText('สแกนแล้ว: น้ำดื่ม 600 มล.').waitFor();
    expect(await lines()).toEqual(['น้ำดื่ม 600 มล. 14.00 2', 'โซดา 12.00 1']);
  });

  it('ไม่ทิ้งตัวเลขไว้ในช่องค้นหา และคำที่พิมพ์ค้างยังอยู่', async () => {
    await search().pressSequentially('สบู่', { delay: 80 });
    await page.waitForTimeout(100);
    await scan('8850000000013');
    await bill().getByText('สแกนแล้ว').waitFor();
    expect(await search().inputValue()).toBe('สบู่');
    expect(await lines()).toEqual(['น้ำดื่ม 600 มล. 7.00 1']);
  });

  it('คนพิมพ์เลขแล้วกด Enter เป็นการค้นหา ไม่ใช่การสแกน', async () => {
    await search().pressSequentially('8850000000013', { delay: 80 });
    await search().press('Enter');
    expect(await search().inputValue()).toBe('8850000000013');
    expect(await lines()).toEqual([]);
  });

  it('แป้นพิมพ์ภาษาไทยได้รหัสเดิม', async () => {
    const thai: Record<string, string> = { 0: 'จ', 1: 'ๅ', 3: '-', 5: 'ถ', 8: 'ค' };
    await search().focus();
    const session = await page.context().newCDPSession(page);
    const keys = [...'8850000000013'].map((digit) => ({
      code: `Digit${digit}`,
      key: thai[digit] ?? '',
    }));
    // ส่งรวดเดียวโดยไม่รอผลทีละปุ่ม ให้ถี่เหมือนเครื่องสแกน
    await Promise.all([
      ...keys.flatMap(({ code, key }) => [
        session.send('Input.dispatchKeyEvent', { type: 'keyDown', code, key, text: key }),
        session.send('Input.dispatchKeyEvent', { type: 'keyUp', code, key }),
      ]),
      session.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Enter', key: 'Enter' }),
    ]);
    await bill().getByText('สแกนแล้ว: น้ำดื่ม 600 มล.').waitFor();
    expect(await search().inputValue()).toBe('');
  });

  it('เครื่องสแกนที่ส่งช้าหรือส่ง Enter สองครั้ง ไม่กดสินค้าที่แตะไว้ก่อนหน้า', async () => {
    await tile('โซดา').click();
    await page.keyboard.type('8850000000013', { delay: 80 });
    await page.keyboard.press('Enter');
    await bill().getByText('สแกนแล้ว').waitFor();
    await scan('8850000000013');
    await page.keyboard.press('Enter');
    expect(await lines()).toEqual(['โซดา 12.00 1', 'น้ำดื่ม 600 มล. 14.00 2']);
    await page.keyboard.type('885');
    await page.keyboard.press('Enter');
    await bill().getByText('อ่านบาร์โค้ดไม่ครบ').waitFor();
    expect(await lines()).toEqual(['โซดา 12.00 1', 'น้ำดื่ม 600 มล. 14.00 2']);
  });

  it('ใช้แป้นพิมพ์อย่างเดียวได้ เว้นวรรคแล้วกด Tab หรือ Enter ไม่ถูกนับเป็นการสแกน', async () => {
    await tile('โซดา').focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
    expect(await lines()).toEqual(['โซดา 24.00 2']);
    await page.keyboard.press('Space');
    await page.keyboard.press('Tab');
    expect(await tile('ชาเขียวขวด').evaluate((item) => item === document.activeElement)).toBe(true);
    await button('ลบ โซดา').focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('Tab');
    await button('ย้อนกลับ').press('Enter');
    expect(await lines()).toEqual(['โซดา 36.00 3']);
  });

  it('ไม่พบสินค้า บอกเลข ไม่เปลี่ยนบิล และสแกนชิ้นถัดไปได้เลย', async () => {
    await tile('โซดา').click();
    await scan('8859999999999');
    await dialog('ไม่พบสินค้านี้').getByText('8859999999999').waitFor();
    expect(await lines()).toEqual(['โซดา 12.00 1']);
    await scan('8850000000013');
    await bill().getByText('สแกนแล้ว').waitFor();
    expect(await dialog('ไม่พบสินค้านี้').count()).toBe(0);

    await scan('8859999999999');
    await button('ค้นหาด้วยชื่อ').click();
    await page.waitForFunction(() => document.activeElement?.tagName === 'INPUT');
  });

  it('สแกนของที่หมดหรือของที่ชั่งน้ำหนัก และสแกนระหว่างใส่น้ำหนัก', async () => {
    await scan('8850000000020');
    await bill().getByText('น้ำส้มคั้น หมดชั่วคราว ไม่ได้ใส่บิล').waitFor();
    await scan('8850000000037');
    await dialog('กล้วยน้ำว้า').waitFor();
    await scan('8850000000013');
    await dialog('กล้วยน้ำว้า').getByText('ใส่น้ำหนักให้เสร็จก่อน').waitFor();
    expect(await lines()).toEqual([]);
  });
});

describe('กล้อง', () => {
  const show = (...codes: string[]) =>
    page.evaluate((now) => {
      globalThis.visibleCodes = now;
    }, codes);
  const openCamera = async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      globalThis.visibleCodes = [];
      class FakeDetector {
        static getSupportedFormats = async () => ['ean_13'];
        detect = async () => globalThis.visibleCodes.map((rawValue) => ({ rawValue }));
      }
      Object.assign(globalThis, { BarcodeDetector: FakeDetector });
    });
    await open();
    await button('สแกนด้วยกล้อง').click();
  };

  it.each([
    ['ของชั่งน้ำหนัก', '8850000000037', 'กล้วยน้ำว้า'],
    ['ของที่ไม่พบ', '8859999999999', 'ไม่พบสินค้านี้'],
  ])('%sอยู่ในภาพเดียวกับของอื่น หน้าต่างไม่หายไปเอง', async (_name, code, title) => {
    await openCamera();
    await show(code, '8850000000013');
    await dialog(title).waitFor();
    await page.waitForTimeout(1000);
    expect(await dialog(title).count()).toBe(1);
    await dialog(title).getByRole('button', { name: 'ปิด' }).click();
    await button(/^ดูบิล 1 รายการ/).waitFor();
  });

  it('สแกนต่อเนื่อง ถือค้างไว้นับครั้งเดียว และปิดกล้องเมื่อออก', async () => {
    await openCamera();
    await show('8850000000013');
    await button(/^ดูบิล 1 รายการ/).waitFor();
    await page.waitForTimeout(2000);
    await show('012345678905');
    await button(/^ดูบิล 2 รายการ/).waitFor();
    await page.screenshot({ path: 'test-results/ui/sale-camera.png' });

    const isLive = await page
      .locator('video')
      .evaluateHandle((video) => (video as HTMLVideoElement).srcObject as MediaStream);
    await button(/^ดูบิล/).click();
    expect(await isLive.evaluate((stream) => stream.active)).toBe(false);
    expect(await lines()).toEqual(['น้ำดื่ม 600 มล. 7.00 1', 'โซดา 12.00 1']);
  });

  it.each([
    ['เบราว์เซอร์ไม่รองรับ', false, 'เบราว์เซอร์นี้สแกนด้วยกล้องไม่ได้'],
    ['ไม่ได้รับอนุญาต', true, 'แอปยังไม่ได้รับอนุญาตให้ใช้กล้อง'],
  ])('%s บอกทางไปต่อ', async (_name, supported, message) => {
    await page.addInitScript((hasDetector) => {
      const fakeDetector = Object.assign(function FakeDetector() {}, {
        getSupportedFormats: async () => ['ean_13'],
      });
      Object.assign(globalThis, { BarcodeDetector: hasDetector ? fakeDetector : undefined });
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException('', 'NotAllowedError');
      };
    }, supported);
    await open();
    await button('สแกนด้วยกล้อง').click();
    await page.getByText(message).waitFor();
  });
});

describe('เก็บบิลที่ทำอยู่', () => {
  /** เปิดฐานของเครื่องจากนอกแอป แล้วทำงานหนึ่ง transaction ซึ่งเริ่มหลังการบันทึกที่แอปสั่งไว้ก่อน */
  const inDatabase = (storeName: string, change: Record<string, unknown> | null) =>
    page.evaluate(
      async ([store, update]) => {
        const names = (await indexedDB.databases()).map(({ name }) => name ?? '');
        const name = names.find((value) => /^pos-(?!app)/.test(value)) ?? '';
        await new Promise<void>((resolve, reject) => {
          const opening = indexedDB.open(name);
          opening.onerror = () => reject(opening.error);
          opening.onsuccess = () => {
            const transaction = opening.result.transaction(store, 'readwrite');
            const rows = transaction.objectStore(store);
            const reading = rows.getAll();
            reading.onsuccess = () => {
              const row = reading.result.find((item) => item.name && item.name === update?.name);
              if (update) rows.put({ ...row, ...update });
            };
            transaction.oncomplete = () => {
              opening.result.close();
              resolve();
            };
          };
        });
      },
      [storeName, change] as const,
    );
  /** การแตะไม่รอดิสก์ จึงให้การบันทึกครั้งสุดท้ายจบก่อนปิดหน้า */
  const reopen = async () => {
    await inDatabase('state', null);
    await page.reload();
    await search().waitFor();
  };

  it('เปิดแอปใหม่แล้วรายการ จำนวน และยอดอยู่ครบ และแก้ต่อได้', async () => {
    await open();
    await tile('โซดา').click();
    await tile('ปลาเส้น').click();
    await tile('โซดา').click();
    await tile('กล้วยน้ำว้า').click();
    for (const key of ['8', '5', '0']) await button(key).click();
    await button(/^ใส่บิล/).click();
    await pay('63.75').waitFor();
    const before = await lines();
    await reopen();
    expect(await lines()).toEqual(before);
    await pay('63.75').waitFor();

    await button('ลบ ปลาเส้น').click();
    await tile('โซดา').click();
    await reopen();
    expect(await lines()).toEqual(['โซดา 36.00 3', 'กล้วยน้ำว้า 29.75 0.850 กก. ยกเว้น VAT']);
  });

  it('ลบจนบิลว่างแล้วเปิดใหม่ บิลยังว่าง', async () => {
    await open();
    await tile('โซดา').click();
    await button('ลบ โซดา').click();
    await reopen();
    await page.getByText('บิลยังว่าง').waitFor();
  });

  it('ไปหน้าอื่นแล้วกลับมา รายการยังอยู่', async () => {
    await open();
    for (let count = 0; count < 5; count += 1) await tile('โซดา').click();
    await button('ปิดกะ').click();
    await button('ขาย').click();
    await search().waitFor();
    expect(await lines()).toEqual(['โซดา 60.00 5']);
  });

  it('ราคาเปลี่ยนระหว่างนั้น ของเดิมใช้ราคาเดิม ของที่เพิ่มแยกแถวในราคาใหม่', async () => {
    await open();
    await tile('โซดา').click();
    await pay('12.00').waitFor();
    await inDatabase('products', { name: 'โซดา', priceSatang: 1500 });
    await reopen();
    await tile('โซดา').click();
    expect(await lines()).toEqual(['โซดา 12.00 1', 'โซดา 15.00 1']);
  });

  it('เปลี่ยนเครื่องขณะเปิดหน้าขาย บิลไม่ตามไปอยู่ในร้านอื่น', async () => {
    await open();
    await tile('โซดา').click();
    await page.evaluate(() => globalThis.showShop('no-vat'));
    await page.getByText('บิลยังว่าง').waitFor();
    await tile('ปลาเส้น').click();
    expect(await lines()).toEqual(['ปลาเส้น 10.00 1']);
  });

  it('รายการที่แอปรุ่นนี้อ่านไม่ได้ ไม่ทำให้หน้าขายเปิดไม่ขึ้น และลบออกได้', async () => {
    await open();
    await inDatabase('state', {
      key: 'cart',
      value: [
        {
          id: 1,
          productId: 'x',
          name: 'ของรุ่นใหม่',
          sellBy: 'piece',
          unitName: 'ชิ้น',
          taxCategory: 'unknown',
          unitPriceSatang: 1000,
          modifiersSatang: 0,
          qtyMilli: 1000,
        },
      ],
    });
    await reopen();
    await page.getByRole('alert').getByText('มีรายการที่แอปรุ่นนี้อ่านไม่ได้').waitFor();
    expect(await pay('–').getAttribute('aria-disabled')).toBe('true');
    await button('ลบ ของรุ่นใหม่').click();
    await tile('โซดา').click();
    await pay('12.00').waitFor();
  });

  it('บันทึกไม่ได้แล้วไปหน้าอื่น บิลยังอยู่ และบันทึกเองเมื่อทำได้', async () => {
    await page.clock.install();
    await open();
    await tile('โซดา').click();
    await inDatabase('state', null);
    await breakSaving();
    await tile('ปลาเส้น').click();
    await tile('สบู่ก้อน').click();
    await button('ลบ โซดา').click();
    const warning = page.getByText('ถ้าปิดแอปตอนนี้รายการจะหาย').filter({ visible: true });
    await warning.waitFor();
    await button('ปิดกะ').click();
    await button('ขาย').click();
    await search().waitFor();
    expect(await lines()).toEqual(['ปลาเส้น 10.00 1', 'สบู่ก้อน 18.00 1']);
    await warning.waitFor();
    await repairSaving();
    await page.clock.runFor(10_000);
    await warning.waitFor({ state: 'detached' });
    await reopen();
    expect(await lines()).toEqual(['ปลาเส้น 10.00 1', 'สบู่ก้อน 18.00 1']);
  });

  it.each([1280, 360])('จอ %i px บันทึกไม่ได้ก็ขายต่อได้ และเตือนจนกว่าจะบันทึกได้', async (width) => {
    await page.setViewportSize({ width, height: 800 });
    await open();
    const warning = page.getByText('ถ้าปิดแอปตอนนี้รายการจะหาย').filter({ visible: true });
    await breakSaving();
    await tile('โซดา').click();
    await warning.waitFor();
    await repairSaving();
    await tile('ปลาเส้น').click();
    await warning.waitFor({ state: 'detached' });
    await reopen();
    if (width < 960) await button(/^ดูบิล 2 รายการ/).click();
    expect(await lines()).toEqual(['โซดา 12.00 1', 'ปลาเส้น 10.00 1']);
  });
});

describe('ขายได้ทีละแท็บ', () => {
  const elsewhere = (tab: Page) => tab.getByRole('heading', { name: 'แอปเปิดอยู่ในอีกแท็บ' });
  const takeOver = (tab: Page) => tab.getByRole('button', { name: 'ใช้แท็บนี้แทน' });
  const billOf = (tab: Page) => tab.getByRole('region', { name: 'บิล' }).getByRole('listitem');
  const openSecond = async () => {
    const second = await page.context().newPage();
    second.setDefaultTimeout(5000);
    second.on('pageerror', (error) => pageErrors.push(error));
    await second.goto(web.url);
    await elsewhere(second).waitFor();
    return second;
  };

  it.each([360, 1280])('จอ %i px แท็บที่สองใช้แทนได้ บิลตามมา และแท็บเดิมหยุด', async (width) => {
    await open();
    await tile('โซดา').click();
    await pay('12.00').waitFor();
    const second = await openSecond();
    await second.setViewportSize({ width, height: 800 });
    await expectAccessible(second);
    await second.screenshot({ path: `test-results/ui/second-tab-${width}.png` });
    await search().waitFor();

    await takeOver(second).click();
    await elsewhere(page).waitFor();
    if (width < 960) await second.getByRole('button', { name: /^ดูบิล 1 รายการ/ }).click();
    await billOf(second).filter({ hasText: 'โซดา' }).waitFor();

    // แย่งกลับแล้วได้บิลล่าสุด ไม่ใช่บิลที่เคยอยู่บนจอนี้
    await second.getByRole('button', { name: 'ลบ โซดา' }).click();
    await takeOver(page).click();
    await page.getByText('บิลยังว่าง').waitFor();
    await elsewhere(second).waitFor();
  });

  it('ปิดแท็บแรกแล้ว แท็บที่เปิดดูอยู่เข้าหน้าขายเองพร้อมบิลเดิม', async () => {
    await open();
    await tile('โซดา').click();
    await pay('12.00').waitFor();
    const second = await openSecond();
    await page.close();
    await billOf(second).filter({ hasText: 'โซดา' }).waitFor();
  });

  it('รายการที่เก็บไม่สำเร็จก่อนถูกแย่ง ไม่กลับมาทับบิลที่ใหม่กว่า', async () => {
    await open();
    await breakSaving();
    await tile('โซดา').click();
    await page.getByText('ถ้าปิดแอปตอนนี้รายการจะหาย').filter({ visible: true }).waitFor();
    const second = await openSecond();
    await takeOver(second).click();
    await second.getByRole('button', { name: /ปลาเส้น/ }).click();
    await billOf(second).filter({ hasText: 'ปลาเส้น' }).waitFor();
    await elsewhere(page).waitFor();
    // จองสิทธิ์ไม่ได้เพราะพื้นที่ยังเต็ม จึงไม่เปิดหน้าขายที่บันทึกอะไรไม่ได้เลย
    await takeOver(page).click();
    await page.getByText('เปิดหน้าขายไม่สำเร็จ').waitFor();
    // อีกแท็บได้สิทธิ์คืน ร้านจึงยังมีแท็บที่ขายได้
    await billOf(second).filter({ hasText: 'ปลาเส้น' }).waitFor();
    await repairSaving();
    await button('ลองใหม่').click();
    await takeOver(page).click();
    await search().waitFor();
    expect(await lines()).toEqual(['ปลาเส้น 10.00 1']);
  });
});

describe('ข้อมูลร้าน', () => {
  it('ร้านไม่จด VAT ไม่มีบรรทัด VAT', async () => {
    await open('?shop=no-vat');
    await tile('ไข่ไก่').click();
    await pay('5.00').waitFor();
    expect(await bill().getByText('VAT').count()).toBe(0);
  });

  it('ไม่มีอัตรา VAT ไม่เดายอดและรับเงินไม่ได้', async () => {
    await open('?shop=no-rate');
    await tile('โซดา').click();
    await page.getByRole('alert').getByText('คิดเงินไม่ได้').waitFor();
    expect(await pay('–').getAttribute('aria-disabled')).toBe('true');
  });

  it('เครื่องที่ไม่มีชุดเลขบิลขายไม่ได้ และบอกให้จับคู่ใหม่', async () => {
    await page.goto(`${web.url}?shop=no-series`);
    await page.getByText('เครื่องนี้ไม่มีชุดเลขบิล').waitFor();
    expect(await search().count()).toBe(0);
  });

  it('รับข้อมูลร้านไม่ครบ ยังไม่เปิดหน้าขาย', async () => {
    await page.goto(`${web.url}?shop=not-ready`);
    await page.getByText('ยังไม่พร้อมขาย').waitFor();
    await button('ลองใหม่').click();
    await page.getByText('ยังไม่พร้อมขาย').waitFor();
    expect(await search().count()).toBe(0);
  });

  it('เปิดหน้าไว้แล้วเน็ตหลุด ยังขายได้', async () => {
    await open();
    await page.context().setOffline(true);
    await tile('โซดา').click();
    await scan('8850000000013');
    await pay('19.00').click();
    await dialog('ยังรับเงินไม่ได้').waitFor();
  });
});

describe('สินค้า 2,000 รายการ', () => {
  beforeEach(() => open('?products=2000'));

  it('เลื่อนไปถึงรายการสุดท้ายได้', async () => {
    const scroller = page.locator('[class*="gridScroll"]');
    await expect
      .poll(
        async () => {
          await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight));
          return tiles().count();
        },
        { timeout: 15_000 },
      )
      .toBe(2000);
  });
});

describe.each([360, 600, 960, 1280])('จอกว้าง %i px', (width) => {
  it.each(['normal', 'large'])('ตัวหนังสือ %s ไม่ล้น จุดกดใหญ่พอ และผ่าน axe', async (size) => {
    await page.setViewportSize({ width, height: 800 });
    await open(`?text=${size}`);
    await page.evaluate(() => document.fonts.ready);
    const wide = width >= 960;

    const check = async (name: string) => {
      const { overflowing, small } = await page.evaluate(() => {
        const label = (element: Element) =>
          `${element.className} ${element.getAttribute('aria-label') ?? element.textContent}`;
        const shown = [...document.querySelectorAll('body *')].filter(
          (element) => element.getClientRects().length > 0,
        );
        // แถบหมวดเลื่อนซ้ายขวาได้โดยตั้งใจ
        const scrolls = (element: Element) =>
          element.closest('[class*="categories"], [class*="srOnly"]') !== null;
        return {
          overflowing: shown
            .filter(
              (element) =>
                !scrolls(element) &&
                (element.getBoundingClientRect().right > innerWidth + 0.5 ||
                  (element.tagName !== 'INPUT' &&
                    element.scrollWidth > element.clientWidth + 1 &&
                    element.clientWidth > 0)),
            )
            .map(label),
          small: shown
            .filter((element) => {
              if (!element.matches('button, input')) return false;
              const box = element.tagName === 'INPUT' ? element.parentElement : element;
              const { width, height } = (box ?? element).getBoundingClientRect();
              return width < 48 || height < 48;
            })
            .map(label),
        };
      });
      expect(overflowing, name).toEqual([]);
      expect(small, name).toEqual([]);
      await page.evaluate(axe.source);
      const violations = await page.evaluate(async () => {
        const runner = (window as unknown as { axe: typeof axe }).axe;
        const result = await runner.run({ runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] });
        return result.violations.map(({ id, nodes }) => ({ id, nodes: nodes.map((n) => n.html) }));
      });
      expect(violations, name).toEqual([]);
      await page.screenshot({ path: `test-results/ui/sale-${width}-${size}-${name}.png` });
    };

    await tile('ผงซักฟอก').click();
    for (let count = 0; count < 3; count += 1) await tile('ไข่ไก่').click();
    await tile('หอมแดง').click();
    await button('5').click();
    await button('00').click();
    await check('weight');
    await button(/^ใส่บิล/).click();
    await check('products');
    const columns = await page
      .locator('[class*="grid"] > [class*="tile"]')
      .evaluateAll((items) => new Set(items.map((item) => item.getBoundingClientRect().x)).size);
    if (width === 1280) expect(columns).toBe(size === 'large' ? 3 : 4);
    if (!wide) expect(columns).toBe(width < 600 ? 2 : 3);

    if (!wide) await button(/^ดูบิล 5 รายการ/).click();
    await button('ลบ หอมแดง').click();
    await check('bill');
    await scan('8859999999999');
    await dialog('ไม่พบสินค้านี้').waitFor();
    await check('unknown-code');
  });
});
