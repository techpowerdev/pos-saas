import { describe, expect, it } from 'vitest';
import { isBrowserSafe } from './browser.ts';

const android = (browser: string) =>
  `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) ${browser} Safari/537.36`;

describe('เบราว์เซอร์ที่เก็บบิลได้', () => {
  it.each([
    ['Chrome 159', android('Chrome/159.0.0.0'), true],
    ['Chrome 160 บนมือถือ', android('Chrome/160.0.0.0 Mobile'), true],
    ['Chrome 158', android('Chrome/158.0.0.0'), false],
    ['Chrome 99', android('Chrome/99.0.0.0'), false],
    ['Samsung Internet ที่ใช้ Chromium เก่า', android('SamsungBrowser/29.0 Chrome/136.0.0.0'), false],
    ['Edge 159', `${android('Chrome/159.0.0.0')} Edg/159.0.0.0`, true],
    ['Chromium 158', android('Chromium/158.0.0.0'), false],
    ['แบบไม่มีจอ 153', android('HeadlessChrome/153.0.0.0'), false],
    [
      'Safari บน iPhone',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
      true,
    ],
  ])('%s', (_name, userAgent, expected) => {
    expect(isBrowserSafe(userAgent, false)).toBe(expected);
  });

  it('Chromium ที่ซ่อนรุ่นไว้ถือว่าไม่ปลอดภัย', () => {
    const safari = 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15';
    expect(isBrowserSafe(safari, false)).toBe(true);
    expect(isBrowserSafe(safari, true)).toBe(false);
    expect(isBrowserSafe(android('Version/4.0'), false)).toBe(false);
  });

  it('Firefox บน Android ไม่ใช่ Chromium', () => {
    const firefox = 'Mozilla/5.0 (Android 14; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0';
    expect(isBrowserSafe(firefox, false)).toBe(true);
  });
});
