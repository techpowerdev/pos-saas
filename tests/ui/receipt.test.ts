import type { ReceiptLine } from '@pos/core';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { expectAccessible, startSaleTest, startWeb } from './web.ts';

describe('ภาพใบเสร็จ', () => {
  let web: Awaited<ReturnType<typeof startWeb>>;
  let page: Page;
  beforeAll(async () => {
    web = await startWeb();
    page = await web.browser.newPage();
    await page.goto(`${web.origin}/ui.html`);
    // vitest แปลง import() ในฟังก์ชันที่ส่งเข้าหน้าเว็บ จึงโหลดด้วยแท็กสคริปต์แทน
    await page.addScriptTag({
      type: 'module',
      content: `import { drawReceipt } from '/src/receipt-tax/index.ts'; Object.assign(window, { drawReceipt });`,
    });
    await page.waitForFunction(() => 'drawReceipt' in window);
  });
  afterAll(() => web?.close());

  type Band = {
    width: number;
    height: number;
    colors: number[];
    hasInk: boolean;
    /** จุดดำแตะขอบขวา แปลว่าตัวหนังสือล้น */
    touchesRight: boolean;
    /** ช่องว่างแนวตั้งที่กว้างที่สุดในบรรทัดแรก */
    widestGap: number;
  };
  const draw = (lines: ReceiptLine[], paper: '58' | '80'): Promise<Band[]> =>
    page.evaluate(
      async ([content, size]) => {
        const { drawReceipt } = window as unknown as {
          drawReceipt: (lines: ReceiptLine[], paper: string) => Promise<ImageData[]>;
        };
        const bands = await drawReceipt(content, size);
        return bands.map(({ width, height, data }) => {
          const isBlack = (x: number, y: number) => data[(y * width + x) * 4] === 0;
          const rows = Array.from({ length: height }, (_, y) => y);
          const firstRow = rows.slice(0, 34);
          let gap = 0;
          let widestGap = 0;
          let hasInk = false;
          for (let x = 0; x < width; x += 1) {
            const isInked = firstRow.some((y) => isBlack(x, y));
            if (isInked && hasInk) widestGap = Math.max(widestGap, gap);
            hasInk ||= isInked;
            gap = isInked ? 0 : gap + 1;
          }
          return {
            width,
            height,
            colors: [...new Set(data)].sort((a, b) => a - b),
            hasInk,
            touchesRight: rows.some((y) => isBlack(width - 1, y)),
            widestGap,
          };
        });
      },
      [lines, paper] as const,
    );

  const long = 'ผงซักฟอกสูตรเข้มข้นกลิ่นดอกไม้'.repeat(6);
  it.each([
    ['58', 384],
    ['80', 576],
  ] as const)('%s มม. กว้าง %i จุด มีแต่ขาวกับดำ ชื่อยาวไม่ล้นและไม่ทับยอด', async (paper, dots) => {
    for (const text of [long, 'W'.repeat(200), 'กี่ยุ้'.repeat(40)]) {
      const [band, ...rest] = await draw([{ style: 'item', text, value: '1,234,567.00' }], paper);
      expect(rest).toEqual([]);
      expect(band).toMatchObject({ width: dots, colors: [0, 255], touchesRight: false });
      expect(band?.widestGap).toBeGreaterThanOrEqual(12);
    }
    const styles = ['shop', 'seller', 'title', 'queue', 'note', 'detail'] as const;
    for (const style of styles) {
      const [band] = await draw([{ style, text: long }], paper);
      expect(band).toMatchObject({ hasInk: true, touchesRight: false });
    }
  });

  it('ค่าทางขวาที่ยาวมากลงบรรทัดใหม่ ไม่บีบข้อความทางซ้าย', async () => {
    const short = { style: 'info', text: 'จุดคิดเงิน 01' } as const;
    const [one] = await draw([{ ...short, value: 'โดย ฝน' }], '58');
    const [many] = await draw([{ ...short, value: `โดย ${long}` }], '58');
    expect(many?.height).toBeGreaterThan((one?.height ?? 0) * 3);
    expect(many?.touchesRight).toBe(false);
  });

  it('บิล 500 รายการวาดได้ครบโดยแบ่งเป็นช่วง', async () => {
    const lines: ReceiptLine[] = Array.from({ length: 500 }, () => [
      { style: 'item' as const, text: `1 ${long}`, value: '1.00' },
      { style: 'detail' as const, text: 'ใหญ่' },
    ]).flat();
    const bands = await draw(lines, '58');
    const [single] = await draw(lines.slice(0, 2), '58');
    const total = bands.reduce((sum, { height }) => sum + height, 0);
    expect(total).toBe((single?.height ?? 0) * 500);
    expect(bands.every(({ height, hasInk }) => height <= 2000 && hasInk)).toBe(true);
  });
});

describe('ดูใบเสร็จหลังปิดบิล', () => {
  let web: Awaited<ReturnType<typeof startSaleTest>>;
  let browser: Browser;
  let page: Page;
  const pageErrors: Error[] = [];
  beforeAll(async () => {
    web = await startSaleTest('receipt-test');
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

  const button = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' });
  const closed = () => page.getByRole('region', { name: 'ปิดบิลแล้ว' });
  const dialog = () => page.getByRole('dialog', { name: 'ใบเสร็จ' });
  const texts = () => dialog().getByRole('listitem').allInnerTexts();
  const pauseTaps = () => page.waitForTimeout(550);
  const scan = async (code: string) => {
    await page.keyboard.type(code);
    await page.keyboard.press('Enter');
  };
  /** ปิดบิลหนึ่งใบด้วยเงินสด 100 บาท */
  const closeOne = async (query: string, product: string) => {
    await page.goto(`${web.url}${query}`);
    await page.getByRole('textbox', { name: 'ค้นหาสินค้า' }).waitFor();
    await page.locator('[class*="grid"] button').filter({ hasText: product }).click();
    if (query.includes('cafe')) await button(/^ใส่บิล/).click();
    if ((page.viewportSize()?.width ?? 0) < 960) {
      await pauseTaps();
      await button(/^ดูบิล/).click();
    }
    await pauseTaps();
    await button(/^รับเงิน/).click();
    await pauseTaps();
    await button('100').click();
    await button('ปิดบิล').click();
    await closed().waitFor();
    await pauseTaps();
  };

  it('เปิดตอนไม่มีเน็ตได้ เนื้อหาตรงกับบิล และสลับขนาดกระดาษได้', async () => {
    await page.goto(web.url);
    await page.evaluate(() => document.fonts.ready);
    await closeOne('?shop=cafe', 'ลาเต้เย็น');
    await page.context().setOffline(true);
    await button('ดูใบเสร็จ').click();
    await dialog().locator('canvas').waitFor();
    const lines = await texts();
    expect(lines[0]).toBe('ร้านของชำสมมติ');
    expect(lines).toContain('บริษัท ตัวอย่างสมมติ จำกัด');
    expect(lines).toContain('เลขประจำตัวผู้เสียภาษี 0000000000001');
    expect(lines).toContain('จุดคิดเงิน 01 โดย ฝน สมมติ');
    expect(lines.find((line) => line.startsWith('R01A-000001 '))).toMatch(
      / \d\d\/\d\d\/25\d\d \d\d:\d\d$/,
    );
    expect(lines).toContain('คิว 1');
    expect(lines).toContain('1 ลาเต้เย็น 65.00');
    expect(lines.slice(-4)).toEqual(['รวม 65.00', 'เงินสด 100.00', 'เงินทอน 35.00', 'ขอบคุณที่อุดหนุน']);
    expect(lines.join()).not.toMatch(/ใบกำกับภาษี|VAT/);

    const width = () => dialog().locator('canvas').getAttribute('width');
    expect(await width()).toBe('384');
    await button('80 มม.').click();
    await expect.poll(width).toBe('576');
    await button('ปิด').click();
    await closed().getByText('35.00').waitFor();
  });

  it('สแกนขณะเปิดใบเสร็จไม่เริ่มบิลใหม่ ปิดแล้วสแกนได้ตามเดิม', async () => {
    await closeOne('?shop=no-vat', 'โซดา');
    await button('ดูใบเสร็จ').click();
    await dialog().locator('canvas').waitFor();
    expect((await texts()).join()).not.toContain('เลขประจำตัวผู้เสียภาษี');
    await scan('8850000000013');
    await dialog().getByText('สินค้าที่สแกนยังไม่ได้ใส่บิล').waitFor();
    await button('ปิด').click();
    await pauseTaps();
    await closed().getByText('88.00').waitFor();
    await scan('8850000000013');
    await button('รับเงิน 7.00').waitFor();
  });

  it('อ่านบิลไม่ได้ บอกว่าบิลบันทึกแล้ว ลองใหม่ได้ และขายต่อได้', async () => {
    await closeOne('', 'โซดา');
    await page.evaluate(() => {
      const store = IDBObjectStore.prototype;
      const { get } = store;
      Object.assign(globalThis, { faults: 0, repair: () => Object.assign(store, { get }) });
      store.get = () => {
        Object.assign(globalThis, { faults: 1 });
        throw new DOMException('', 'UnknownError');
      };
    });
    await button('ดูใบเสร็จ').click();
    await dialog().getByText('เปิดใบเสร็จไม่ได้ แต่บิลนี้บันทึกแล้ว').waitFor();
    const faults = await page.evaluate(() => {
      const broken = globalThis as unknown as { faults: number; repair(): void };
      broken.repair();
      return broken.faults;
    });
    expect(faults).toBe(1);
    await button('ลองอีกครั้ง').click();
    await dialog().locator('canvas').waitFor();
    await button('ปิด').click();
    await pauseTaps();
    await closed().getByText('R01A-000001').waitFor();
    await button('ขายบิลต่อไป').click();
    await page.getByText('บิลยังว่าง').waitFor();
  });

  it.each([
    [360, 'normal'],
    [360, 'large'],
    [600, 'normal'],
    [600, 'large'],
    [1280, 'normal'],
    [1280, 'large'],
  ])('จอ %i ตัวหนังสือ %s ไม่ล้นและผ่านตัวตรวจการเข้าถึง', async (width, text) => {
    await page.setViewportSize({ width, height: 800 });
    await closeOne(`?shop=cafe&text=${text}`, 'ลาเต้เย็น');
    await expectAccessible(page);
    await button('ดูใบเสร็จ').click();
    for (const paper of ['58 มม.', '80 มม.']) {
      await button(paper).click();
      const dots = paper.startsWith('58') ? 384 : 576;
      await dialog().locator(`canvas[width="${dots}"]`).waitFor();
      await expectAccessible(page);
      const box = await dialog().boundingBox();
      expect(box?.y).toBeGreaterThanOrEqual(12);
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(788);
    }
    const folder = process.env.RECEIPT_SHOTS;
    if (folder) await page.screenshot({ path: `${folder}/receipt-${width}-${text}.png` });
  });
});
