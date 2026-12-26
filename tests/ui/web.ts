import { fileURLToPath } from 'node:url';
import axe from 'axe-core';
import jsQR from 'jsqr';
import { chromium, type Locator, type Page } from 'playwright';
import { build, createServer, preview } from 'vite';
import { expect } from 'vitest';

const root = fileURLToPath(new URL('../../apps/web', import.meta.url));

/** แอปที่ build แล้ว ซึ่งมี service worker เหมือนที่ร้านใช้ */
export async function startBuiltWeb(outDir: string) {
  const output = { outDir, emptyOutDir: true };
  // vitest ตั้ง NODE_ENV เป็น test ซึ่งทำให้ได้แอปแบบพัฒนาที่ไม่มี service worker
  const { NODE_ENV } = process.env;
  process.env.NODE_ENV = 'production';
  await build({ root, logLevel: 'error', build: output });
  process.env.NODE_ENV = NODE_ENV;
  const server = await preview({ root, logLevel: 'error', build: output, preview: { port: 0 } });
  const origin = new URL(server.resolvedUrls?.local[0] ?? '').origin;
  return { origin, close: () => server.close() };
}

/** หน้าลองขายของร้านสมมติที่ build แบบเดียวกับที่ปล่อยจริง ไฟล์ทดสอบแต่ละไฟล์ใช้ `name` คนละชื่อ */
export async function startSaleTest(name: string) {
  const output = { outDir: `${root}/dist/${name}` };
  // vitest ตั้ง NODE_ENV เป็น test ซึ่งทำให้ได้ React แบบตอนพัฒนาที่ช้ากว่า
  const { NODE_ENV } = process.env;
  process.env.NODE_ENV = 'production';
  await build({
    root,
    logLevel: 'error',
    build: { ...output, rolldownOptions: { input: `${root}/sale-test.html` } },
  });
  process.env.NODE_ENV = NODE_ENV;
  const server = await preview({ root, logLevel: 'error', build: output, preview: { port: 0 } });
  return {
    url: `${server.resolvedUrls?.local[0]}sale-test.html`,
    close: () => server.close(),
  };
}

/** หน้าเว็บจากซอร์สและเบราว์เซอร์ ใช้ร่วมกันทั้งไฟล์ทดสอบ */
export async function startWeb() {
  const server = await createServer({
    root,
    // ไฟล์ทดสอบที่รันพร้อมกันห้ามใช้ที่เก็บเดียวกัน เพราะ Vite ของแต่ละไฟล์ย้ายโฟลเดอร์ทับกัน แล้วแอปโหลดไม่ขึ้น
    cacheDir: `${root}/node_modules/.vite/ui-${process.env.VITEST_POOL_ID}`,
    server: { port: 0 },
    logLevel: 'error',
  });
  await server.listen();
  const origin = new URL(server.resolvedUrls?.local[0] ?? '').origin;
  const browser = await chromium.launch({
    // Linux ที่ไม่ได้ตั้งภาษาทำให้ Chromium ทิ้งชื่อไฟล์ภาษาไทย
    env: { ...process.env, LC_ALL: 'C.UTF-8' },
  });
  const close = async () => {
    await browser.close();
    await server.close();
  };
  return { origin, browser, close };
}

/** อ่าน QR จากภาพที่ขึ้นบนจอจริง ด้วยโค้ดคนละชุดกับที่ใช้วาด */
export const readQr = async (qr: Locator) => readImage(qr.page(), await qr.screenshot());

/** อ่าน QR จากไฟล์ภาพ PNG */
export async function readImage(page: Page, image: Buffer): Promise<string | undefined> {
  const { data, width, height } = await page.evaluate(async (base64) => {
    const picture = new Image();
    picture.src = `data:image/png;base64,${base64}`;
    await picture.decode();
    const canvas = document.createElement('canvas');
    canvas.width = picture.width;
    canvas.height = picture.height;
    const context = canvas.getContext('2d');
    context?.drawImage(picture, 0, 0);
    const pixels = context?.getImageData(0, 0, canvas.width, canvas.height).data ?? [];
    return { data: [...pixels], width: canvas.width, height: canvas.height };
  }, image.toString('base64'));
  return jsQR(Uint8ClampedArray.from(data), width, height)?.data;
}

/** ไม่ล้นจอ จุดกดไม่เล็กกว่า 48 px และผ่านกฎ WCAG AA ของ axe */
export async function expectAccessible(page: Page): Promise<void> {
  const { overflowing, small } = await page.evaluate(() => {
    // แถบหมวดเลื่อนซ้ายขวาได้โดยตั้งใจ ส่วน srOnly มีไว้ให้โปรแกรมอ่านจอเท่านั้น
    const scrolls = (element: Element) =>
      element.closest('[class*="categories"], [class*="srOnly"]') !== null;
    const describe = (element: Element) =>
      element.getAttribute('aria-label') ?? element.textContent ?? '';
    const visible = [...document.querySelectorAll('button, input, select')].filter(
      (element) => element.getClientRects().length > 0,
    );
    return {
      overflowing: [...document.querySelectorAll('body *')]
        .filter(
          (element) =>
            !scrolls(element) &&
            (element.getBoundingClientRect().right > innerWidth + 0.5 ||
              (element instanceof HTMLElement &&
                element.tagName !== 'INPUT' &&
                element.scrollWidth > element.clientWidth + 1 &&
                element.clientWidth > 0)),
        )
        .map(describe),
      small: visible
        .filter((element) => {
          const box = /INPUT|SELECT/.test(element.tagName) ? element.parentElement : element;
          const { width, height } = (box ?? element).getBoundingClientRect();
          return width < 48 || height < 48;
        })
        .map(describe),
    };
  });
  expect(overflowing).toEqual([]);
  expect(small).toEqual([]);

  await page.evaluate(axe.source);
  const violations = await page.evaluate(async () => {
    const runner = (window as unknown as { axe: typeof axe }).axe;
    const result = await runner.run({ runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] });
    return result.violations.map(({ id, nodes }) => ({ id, nodes: nodes.map((n) => n.html) }));
  });
  expect(violations).toEqual([]);
}
