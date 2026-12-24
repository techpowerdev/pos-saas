import type { Locator, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { expectAccessible, startWeb } from './web.ts';

let web: Awaited<ReturnType<typeof startWeb>>;
let page: Page;

beforeAll(async () => {
  web = await startWeb();
});
afterAll(() => web?.close());

const requests: string[] = [];
const pageErrors: Error[] = [];

beforeEach(async () => {
  requests.length = 0;
  pageErrors.length = 0;
  page = await web.browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('request', (request) => requests.push(request.url()));
  page.on('pageerror', (error) => pageErrors.push(error));
  await page.goto(`${web.origin}/ui.html`);
  await button('รับเงิน 270.00').waitFor();
  await page.evaluate(() => document.fonts.ready);
});

afterEach(async () => {
  await page.close();
  expect(pageErrors).toEqual([]);
});

// Playwright รอให้ปุ่ม aria-disabled กดได้ก่อน จึงต้องสั่งให้คลิกจริงทันที
const force = { force: true };

const button = (name: string) => page.getByRole('button', { name, exact: true });

function look(target: Locator) {
  return target.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      height: element.getBoundingClientRect().height,
      background: style.backgroundColor,
      color: style.color,
      radius: style.borderRadius,
      fontSize: Number.parseFloat(style.fontSize),
      fontWeight: style.fontWeight,
    };
  });
}

const white = 'rgb(255, 255, 255)';
const ink = 'rgb(21, 25, 28)';
const brand = 'rgb(15, 107, 80)';

describe('หน้าตาตรงตามแบบ', () => {
  it('ปุ่มขั้นตอนถัดไป ปุ่มทั่วไป และปุ่มอันตราย', async () => {
    expect(await look(button('รับเงิน 270.00'))).toEqual({
      height: 72,
      background: 'rgb(255, 180, 0)',
      color: ink,
      radius: '16px',
      fontSize: 22,
      fontWeight: '700',
    });
    expect(await look(button('พักบิล'))).toEqual({
      height: 56,
      background: white,
      color: ink,
      radius: '16px',
      fontSize: 17,
      fontWeight: '600',
    });
    expect(await look(button('คืนเงิน'))).toMatchObject({ height: 56, color: 'rgb(163, 34, 26)' });
    expect(await look(button('ปุ่มเล็ก'))).toMatchObject({ height: 48, fontSize: 16 });
  });

  it('ช่องกรอกสูง 56 มีขอบ และบอกจุดที่ผิด', async () => {
    const field = page.getByRole('textbox', { name: 'ชื่อสินค้า' });
    expect(await look(field.locator('..'))).toMatchObject({
      height: 56,
      background: white,
      radius: '16px',
    });
    expect(await field.locator('..').evaluate((box) => getComputedStyle(box).borderTopColor)).toBe(
      'rgb(126, 137, 142)',
    );
    const price = page.getByRole('textbox', { name: 'ราคาขาย' });
    expect(await price.getAttribute('aria-invalid')).toBe('true');
    const note = await price.getAttribute('aria-describedby');
    expect(await page.locator(`[id="${note}"]`).textContent()).toBe('ใส่เป็นตัวเลข เช่น 10');
  });

  it('ตัวเลือกและเมนูที่เปิดอยู่', async () => {
    expect(await look(button('กินที่ร้าน'))).toMatchObject({ background: brand, color: white });
    expect(await look(button('กลับบ้าน'))).toMatchObject({ background: white, color: ink });
    expect(await look(button('ขาย'))).toMatchObject({
      background: 'rgb(221, 240, 232)',
      color: brand,
    });
    expect((await look(page.locator('body'))).background).toBe('rgb(241, 245, 243)');
  });
});

describe('ตัวอักษร', () => {
  it('ใช้ Anuphan จากแอปเอง ไม่เรียกเว็บอื่น', async () => {
    const loaded = await page.evaluate(() =>
      [...document.fonts].filter((font) => font.status === 'loaded').map((font) => font.family),
    );
    expect(loaded.map((family) => family.replaceAll('"', ''))).toEqual(['Anuphan', 'Anuphan']);
    expect(requests.filter((url) => new URL(url).origin !== web.origin)).toEqual([]);
  });

  it('ตัวเลขทุกตัวกว้างเท่ากัน', async () => {
    const widths = await page.evaluate(() =>
      [...'0123456789'].map((digit) => {
        const sample = document.createElement('span');
        sample.textContent = digit.repeat(20);
        document.body.append(sample);
        const { width } = sample.getBoundingClientRect();
        sample.remove();
        return width;
      }),
    );
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(0.1);
  });

  it('ตัวหนังสือใหญ่คูณ 1.17', async () => {
    await button('ใหญ่').click();
    expect((await look(button('พักบิล'))).fontSize).toBeCloseTo(17 * 1.17, 1);
    expect((await look(button('รับเงิน 270.00'))).fontSize).toBeCloseTo(22 * 1.17, 1);
  });
});

describe('การใช้งาน', () => {
  it('ปุ่มที่ยังกดไม่ได้ไม่ส่งฟอร์ม ทั้งแตะและกด Enter', async () => {
    const saved = page.getByTestId('saved');
    const price = page.getByRole('textbox', { name: 'ราคาขาย' });
    await button('บันทึก').click(force);
    await price.press('Enter');
    expect(await saved.textContent()).toBe('บันทึกแล้ว 0 ครั้ง');

    await price.fill('10');
    await price.press('Enter');
    await button('บันทึก').click();
    expect(await saved.textContent()).toBe('บันทึกแล้ว 2 ครั้ง');
  });

  it('แป้นตัวเลขส่งทุกปุ่ม และลบตัวท้ายได้', async () => {
    const shown = page.getByRole('status', { name: 'ตัวเลขที่กด' });
    for (const key of ['1', '2', '0', '00']) await button(key).click();
    expect(await shown.textContent()).toBe('12000');
    await button('ลบตัวท้าย').click();
    expect(await shown.textContent()).toBe('1200');
  });

  it('จำนวนหยุดที่ค่าต่ำสุดและสูงสุด', async () => {
    const add = button('เพิ่มจำนวน ชาไทยเย็น');
    const remove = button('ลดจำนวน ชาไทยเย็น');
    for (let i = 0; i < 3; i += 1) await add.click(force);
    expect(await add.getAttribute('aria-disabled')).toBe('true');
    expect(await add.locator('..').textContent()).toBe('3');
    for (let i = 0; i < 4; i += 1) await remove.click(force);
    expect(await remove.locator('..').textContent()).toBe('1');
  });

  it('ลบแล้วย้อนกลับได้', async () => {
    await button('ลบ เค้กส้ม').click();
    await page.getByText('ลบ เค้กส้ม แล้ว').waitFor();
    await button('ย้อนกลับ').click();
    expect(await page.getByText('ลบ เค้กส้ม แล้ว').count()).toBe(0);
  });

  it('หน้าต่างซ้อนกักโฟกัส ปิดด้วย Esc และคืนโฟกัสให้ปุ่มเดิม', async () => {
    const opener = button('รับเงิน 270.00');
    const dialog = page.getByRole('dialog', { name: 'ใส่รหัสเจ้าของ' });
    for (const close of [
      () => page.keyboard.press('Escape'),
      () => dialog.getByRole('button', { name: 'ปิด' }).click(),
    ]) {
      await opener.focus();
      await page.keyboard.press('Enter');
      await dialog.waitFor();
      expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(
        true,
      );
      await close();
      await dialog.waitFor({ state: 'detached' });
      expect(await opener.evaluate((element) => element === document.activeElement)).toBe(true);
    }
  });
});

describe.each([360, 600, 960, 1280])('จอกว้าง %i px', (width) => {
  it.each(['ปกติ', 'ใหญ่'])('ตัวหนังสือ%s ไม่ล้น จุดกดใหญ่พอ และผ่าน axe', async (size) => {
    await page.setViewportSize({ width, height: 800 });
    await button(size).click();
    // เปิดแถบย้อนกลับไว้ด้วย เพื่อให้ถูกวัดพร้อมกัน
    await button('ลบ เค้กส้ม').click();

    await expectAccessible(page);

    const nav = await page.getByRole('navigation').boundingBox();
    if (width < 960) expect((nav?.y ?? 0) + (nav?.height ?? 0)).toBe(800);
    else expect(nav).toMatchObject({ x: 12, y: 12, width: 92 });

    // เนื้อหาเลื่อนอยู่ในโครงหน้า จึงขยายจอให้สูงพอเพื่อให้ภาพเห็นครบ
    const height = await page
      .getByRole('main')
      .evaluate((main) => main.scrollHeight + innerHeight - main.clientHeight);
    await page.setViewportSize({ width, height });
    const file = `ui-${width}-${size === 'ใหญ่' ? 'large' : 'normal'}.png`;
    await page.screenshot({ path: `test-results/ui/${file}` });
  });
});
