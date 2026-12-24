import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startSaleTest } from './web.ts';

let web: Awaited<ReturnType<typeof startSaleTest>>;
let browser: Browser;

beforeAll(async () => {
  web = await startSaleTest('sale-speed');
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  await web?.close();
});

it('ร้านมีสินค้า 2,000 รายการ แตะแล้วจอเปลี่ยนภายใน 100 มิลลิวินาที เมื่อหน่วงซีพียู 6 เท่า', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`${web.url}?products=2000`);
  await page.getByRole('textbox', { name: 'ค้นหาสินค้า' }).waitFor();
  // ของชิ้นที่ยังขายอยู่ 20 อย่าง ใส่ 10 อย่างหลังไว้ก่อน แล้ววัดตอนแตะ 10 อย่างแรกซึ่งเห็นบนจอโดยไม่ต้องเลื่อน
  const grid = page.locator('[class*="gridScroll"]');
  const addable = grid.getByRole('button').filter({ hasNotText: /หมด$|\/กก\.|\/เมตร/ });
  for (let index = 10; index < 20; index += 1) await addable.nth(index).click();
  // รอให้บิลลงเครื่อง แล้วเปิดใหม่ การแตะครั้งแรกหลังเปิดแอปจึงถูกวัดด้วย
  await page.waitForTimeout(500);
  await page.reload();
  const lines = page.getByRole('region', { name: 'บิล' }).getByRole('listitem');
  await expect.poll(() => lines.count()).toBe(10);
  // แตะตามพิกัด เพราะตัวค้นหาปุ่มของ Playwright ทำงานในหน้าเดียวกัน จะถูกหน่วงและนับรวมไปด้วย
  const points: { x: number; y: number }[] = [];
  for (let index = 0; index < 10; index += 1) {
    const box = await addable.nth(index).boundingBox();
    if (!box) throw new Error('ไม่เห็นสินค้าบนจอ');
    points.push({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  }

  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await page.evaluate(() => {
    const durations: number[] = [];
    Object.assign(globalThis, { durations });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.name === 'click') durations.push(entry.duration);
      }
    }).observe({ type: 'event', durationThreshold: 16 } as PerformanceObserverInit);
  });
  for (let round = 0; round < 4; round += 1) {
    for (const { x, y } of points) {
      await page.mouse.click(x, y);
      await page.waitForTimeout(100);
    }
  }
  await page.waitForTimeout(300);

  const slow = await page.evaluate(
    () => (globalThis as unknown as { durations: number[] }).durations,
  );
  slow.sort((a, b) => b - a);
  console.log(
    `แตะ 40 ครั้ง จอเปลี่ยนช้าสุด ${slow.slice(0, 3)} มิลลิวินาที ค่ากลาง ${slow[20] ?? 'ไม่เกิน 16'}`,
  );
  expect(await lines.count()).toBe(20);
  expect(await lines.locator('[aria-live="polite"]').filter({ hasText: /^4$/ }).count()).toBe(10);
  expect(slow.length).toBeGreaterThan(0);
  // ยอมให้เกินได้ 2 ครั้งใน 40 เพราะเครื่องที่รันชุดทดสอบอาจสะดุดเอง
  expect(slow[2] ?? 0).toBeLessThanOrEqual(100);
});
