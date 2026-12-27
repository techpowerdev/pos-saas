import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { startSaleTest } from './web.ts';

let web: Awaited<ReturnType<typeof startSaleTest>>;
let browser: Browser;
let page: Page;

beforeAll(async () => {
  web = await startSaleTest('sale-speed');
  browser = await chromium.launch();
});
beforeEach(async () => {
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
});
// หน้าที่ยังเปิดอยู่แย่งซีพียูของข้อถัดไป
afterEach(() => page.close());
afterAll(async () => {
  await browser?.close();
  await web?.close();
});

/** หน่วงซีพียู 6 เท่า แล้วจดเวลาตั้งแต่แตะจนจอเปลี่ยน */
async function measureClicks(): Promise<void> {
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
}

const slowestClicks = async (): Promise<number[]> =>
  (
    await page.evaluate(() => (globalThis as unknown as { durations: number[] }).durations)
  ).toSorted((a, b) => b - a);

/** คัดลอกบิลที่ทำอยู่เป็นบิลที่พัก 50 ใบ */
const fillHeldBills = () =>
  page.evaluate(async () => {
    const names = (await indexedDB.databases()).map(({ name }) => name ?? '');
    const opening = indexedDB.open(names.find((name) => /^pos-(?!app)/.test(name)) ?? '');
    await new Promise((resolve) => opening.addEventListener('success', resolve));
    const transaction = opening.result.transaction('state', 'readwrite');
    const state = transaction.objectStore('state');
    const reading = state.get('cart');
    reading.onsuccess = () => {
      const bill = { lines: reading.result.value, channel: 'takeaway', discount: null };
      const value = Array.from({ length: 50 }, (_, index) => ({
        ...bill,
        approval: null,
        id: String(index),
        heldAt: new Date().toISOString(),
      }));
      state.put({ key: 'heldBills', value });
    };
    await new Promise((resolve) => transaction.addEventListener('complete', resolve));
    opening.result.close();
  });

it('ร้านมีสินค้า 2,000 รายการ แตะแล้วจอเปลี่ยนภายใน 100 มิลลิวินาที เมื่อหน่วงซีพียู 6 เท่า', async () => {
  await page.goto(`${web.url}?products=2000&stock=low`);
  await page.getByRole('textbox', { name: 'ค้นหาสินค้า' }).waitFor();
  // ของชิ้นที่ยังขายอยู่ 20 อย่าง ใส่ 10 อย่างหลังไว้ก่อน แล้ววัดตอนแตะ 10 อย่างแรกซึ่งเห็นบนจอโดยไม่ต้องเลื่อน
  const grid = page.locator('[class*="gridScroll"]');
  const addable = grid.getByRole('button').filter({ hasNotText: /หมด$|\/กก\.|\/เมตร/ });
  for (let index = 10; index < 20; index += 1) await addable.nth(index).click();
  // บิลที่มีทั้งส่วนลดรายการและส่วนลดทั้งบิลคิดเงินมากที่สุด
  for (const name of [/^ลดราคา/, /^ส่วนลด/]) {
    await page.getByRole('button', { name }).first().click();
    await page.getByRole('button', { name: '5 %', exact: true }).click();
    await page.getByRole('button', { name: /^ลด .* เหลือ/ }).click();
    await page.waitForTimeout(500);
  }
  // บิลที่พักเต็มเพดาน ใบละ 10 รายการ ต้องไม่ทำให้การแตะช้าลง
  await page.waitForTimeout(500);
  await fillHeldBills();
  // รอให้บิลลงเครื่อง แล้วเปิดใหม่ การแตะครั้งแรกหลังเปิดแอปจึงถูกวัดด้วย
  await page.waitForTimeout(500);
  await page.reload();
  const lines = page.getByRole('region', { name: 'บิล' }).getByRole('listitem');
  await expect.poll(() => lines.count()).toBe(10);
  await page.getByRole('button', { name: 'พักไว้ 50 บิล เปิดดู' }).waitFor();
  // แตะตามพิกัด เพราะตัวค้นหาปุ่มของ Playwright ทำงานในหน้าเดียวกัน จะถูกหน่วงและนับรวมไปด้วย
  const points: { x: number; y: number }[] = [];
  for (let index = 0; index < 10; index += 1) {
    const box = await addable.nth(index).boundingBox();
    if (!box) throw new Error('ไม่เห็นสินค้าบนจอ');
    points.push({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  }

  await measureClicks();
  for (let round = 0; round < 4; round += 1) {
    for (const { x, y } of points) {
      await page.mouse.click(x, y);
      await page.waitForTimeout(100);
    }
  }
  await page.waitForTimeout(300);

  const slow = await slowestClicks();
  console.log(
    `แตะ 40 ครั้ง จอเปลี่ยนช้าสุด ${slow.slice(0, 3)} มิลลิวินาที ค่ากลาง ${slow[20] ?? 'ไม่เกิน 16'}`,
  );
  expect(await lines.count()).toBe(20);
  expect(await lines.locator('[aria-live="polite"]').filter({ hasText: /^4$/ }).count()).toBe(10);
  // ใส่อย่างละ 4 จากที่เหลือ 3 คำเตือนจึงถูกวัดด้วย
  expect(await lines.filter({ hasText: 'เหลือในสต๊อก 3 แต่ขายต่อได้' }).count()).toBe(10);
  expect(slow.length).toBeGreaterThan(0);
  // ยอมให้เกินได้ 2 ครั้งใน 40 เพราะเครื่องที่รันชุดทดสอบอาจสะดุดเอง
  expect(slow[2] ?? 0).toBeLessThanOrEqual(100);
});

it('หน้าต่างตัวเลือกเปิดภายใน 100 มิลลิวินาที เมื่อหน่วงซีพียู 6 เท่า', async () => {
  await page.goto(`${web.url}?shop=cafe&products=2000`);
  const latte = page.locator('[class*="gridScroll"]').getByRole('button', { name: 'ลาเต้เย็น' });
  const tile = await latte.boundingBox();
  if (!tile) throw new Error('ไม่เห็นสินค้าบนจอ');
  await measureClicks();
  for (let round = 0; round < 40; round += 1) {
    await page.mouse.click(tile.x + tile.width / 2, tile.y + tile.height / 2);
    await page.waitForTimeout(200);
    expect(await page.getByRole('dialog').count()).toBe(1);
    // ปิดด้วยแป้นพิมพ์ จึงวัดเฉพาะการแตะเมนู
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
  }
  const slow = await slowestClicks();
  console.log(`เปิดหน้าต่าง 40 ครั้ง ช้าสุด ${slow.slice(0, 3)} มิลลิวินาที ค่ากลาง ${slow[20] ?? 'ไม่เกิน 16'}`);
  expect(slow.length).toBeGreaterThan(0);
  // เกณฑ์เดียวกับการแตะสินค้าด้านบน
  expect(slow[2] ?? 0).toBeLessThanOrEqual(100);
});

it('มีลูกค้า 100 โต๊ะ โต๊ะละ 30 รายการ แตะสินค้าภายใน 100 และเปิดหน้าโต๊ะภายใน 300 มิลลิวินาที เมื่อหน่วงซีพียู 6 เท่า', async () => {
  await page.goto(`${web.url}?products=2000&tables=100`);
  const card = page.getByRole('button', { name: /^โต๊ะ 1\s*มีลูกค้า\s*300.00/ });
  await card.click();
  await page.getByRole('button', { name: 'สั่งเพิ่ม' }).click();
  const soda = page.locator('[class*="gridScroll"]').getByRole('button', { name: 'โซดา' });
  const tile = await soda.boundingBox();
  if (!tile) throw new Error('ไม่เห็นสินค้าบนจอ');
  await page.waitForTimeout(500);
  await measureClicks();
  for (let round = 0; round < 40; round += 1) {
    await page.mouse.click(tile.x + tile.width / 2, tile.y + tile.height / 2);
    await page.waitForTimeout(100);
  }
  await page.waitForTimeout(300);
  const slow = await slowestClicks();
  expect(slow.length).toBeGreaterThan(0);
  expect(slow[2] ?? 0).toBeLessThanOrEqual(100);

  /** ตั้งแต่แตะปุ่มจนเบราว์เซอร์วาดการ์ดครบทุกโต๊ะ */
  const openBoard = () =>
    page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const button = [...document.querySelectorAll('button')].find(
            ({ textContent }) => textContent === 'หน้าโต๊ะ',
          );
          const start = performance.now();
          button?.click();
          const check = () => {
            if (document.querySelectorAll('[data-status]').length < 100) {
              requestAnimationFrame(check);
            } else requestAnimationFrame(() => resolve(performance.now() - start));
          };
          check();
        }),
    );
  const times: number[] = [];
  for (let round = 0; round < 5; round += 1) {
    if (round > 0) {
      await page.getByRole('button', { name: /^โต๊ะ 1\s*ยังไม่สั่ง/ }).click();
      await page.getByRole('button', { name: 'สั่งต่อ' }).click();
      await page.getByText('กำลังสั่ง').waitFor();
      await page.waitForTimeout(600);
    }
    times.push(Math.round(await openBoard()));
  }
  times.sort((a, b) => a - b);
  console.log(`แตะ 40 ครั้ง ช้าสุด ${slow.slice(0, 3)} เปิดหน้าโต๊ะ ${times} มิลลิวินาที`);
  // ค่ากลาง เพราะเครื่องที่รันชุดทดสอบอาจสะดุดเอง
  expect(times[2]).toBeLessThanOrEqual(300);
});

it('สั่งเข้าโต๊ะด้วยมือเดียว แตะเมนูแล้วจอเปลี่ยนภายใน 100 มิลลิวินาที เมื่อหน่วงซีพียู 6 เท่า', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${web.url}?products=2000&tables=2`);
  await page.getByRole('button', { name: /^โต๊ะ 1/ }).click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'สั่งเพิ่ม' }).click();
  await page.waitForTimeout(500);
  const rows = page.getByRole('region', { name: 'สินค้า' }).getByRole('listitem');
  const addable = rows.filter({ hasNotText: /หมด$|\/กก\.|\/เมตร/ });
  const points: { x: number; y: number }[] = [];
  for (let index = 0; index < 4; index += 1) {
    const box = await addable.nth(index).boundingBox();
    if (!box) throw new Error('ไม่เห็นเมนูบนจอ');
    points.push({ x: box.x + 60, y: box.y + box.height / 2 });
  }
  await measureClicks();
  for (let round = 0; round < 10; round += 1) {
    for (const { x, y } of points) {
      await page.mouse.click(x, y);
      await page.waitForTimeout(100);
    }
  }
  await page.waitForTimeout(300);
  const slow = await slowestClicks();
  console.log(`แตะ 40 ครั้ง จอเปลี่ยนช้าสุด ${slow.slice(0, 3)} มิลลิวินาที`);
  await page.getByRole('button', { name: /^ดูรอบนี้ 40/ }).waitFor();
  expect(slow.length).toBeGreaterThan(0);
  expect(slow[2] ?? 0).toBeLessThanOrEqual(100);
});
