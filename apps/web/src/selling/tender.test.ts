import { expect, it } from 'vitest';
import type { KeypadKey } from '../platform/index.ts';
import { addCash, exactTender, NO_TENDER, typeBaht } from './tender.ts';

const type = (keys: KeypadKey[], from = NO_TENDER) => keys.reduce(typeBaht, from).satang;

it('ธนบัตรบวกเพิ่ม แต่เริ่มใหม่หลังกดพอดี', () => {
  expect(addCash(addCash(NO_TENDER, 100), 100).satang).toBe(20_000);
  expect(addCash(exactTender(13_230), 100).satang).toBe(10_000);
  expect(addCash({ satang: 500, source: 'typed' }, 20).satang).toBe(2500);
});

it('แป้นตัวเลขต่อท้ายเลขที่พิมพ์ และเริ่มใหม่หลังกดปุ่มลัด', () => {
  expect(type(['0', '00', '1', '2', '00'])).toBe(120_000);
  expect(type(['8', '5'], exactTender(17_000))).toBe(8500);
  expect(type(['5'], addCash(NO_TENDER, 100))).toBe(500);
  expect(type(['1', '2', 'backspace'])).toBe(100);
  expect(type(['1', 'backspace', 'backspace'])).toBe(0);
  expect(type(['backspace'], exactTender(17_050))).toBe(0);
});

it('เกินเพดานแล้วยอดไม่เปลี่ยน', () => {
  const most = type(['9', '9', '9', '9', '9', '9', '9', '00']);
  expect(most).toBe(99_999_900);
  expect(addCash({ satang: most, source: 'quick' }, 20).satang).toBe(most);
});
