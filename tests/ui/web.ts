import { fileURLToPath } from 'node:url';
import axe from 'axe-core';
import { chromium, type Page } from 'playwright';
import { createServer } from 'vite';
import { expect } from 'vitest';

/** หน้าเว็บจากซอร์สและเบราว์เซอร์ ใช้ร่วมกันทั้งไฟล์ทดสอบ */
export async function startWeb() {
  const server = await createServer({
    root: fileURLToPath(new URL('../../apps/web', import.meta.url)),
    server: { port: 0 },
    logLevel: 'error',
  });
  await server.listen();
  const origin = new URL(server.resolvedUrls?.local[0] ?? '').origin;
  const browser = await chromium.launch();
  const close = async () => {
    await browser.close();
    await server.close();
  };
  return { origin, browser, close };
}

/** ไม่ล้นจอ จุดกดไม่เล็กกว่า 48 px และผ่านกฎ WCAG AA ของ axe */
export async function expectAccessible(page: Page): Promise<void> {
  const { overflowing, small } = await page.evaluate(() => {
    const describe = (element: Element) =>
      element.getAttribute('aria-label') ?? element.textContent ?? '';
    const visible = [...document.querySelectorAll('button, input')].filter(
      (element) => element.getClientRects().length > 0,
    );
    return {
      overflowing: [...document.querySelectorAll('body *')]
        .filter(
          (element) =>
            element.getBoundingClientRect().right > innerWidth + 0.5 ||
            (element instanceof HTMLElement &&
              element.tagName !== 'INPUT' &&
              element.scrollWidth > element.clientWidth + 1 &&
              element.clientWidth > 0),
        )
        .map(describe),
      small: visible
        .filter((element) => {
          const box = element.tagName === 'INPUT' ? element.parentElement : element;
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
