import { expect, it } from 'vitest';
import { documentPrefix, formatDocumentNo } from './document-no.ts';

it('ส่วนหน้าบอกชนิด จุดคิดเงิน และครั้งที่ติดตั้ง', () => {
  expect(documentPrefix('receipt', '01', 1)).toBe('R01A');
  expect(documentPrefix('tax_abbreviated', '01', 2)).toBe('A01B');
  expect(documentPrefix('tax_full', '12', 26)).toBe('F12Z');
  expect(documentPrefix('refund_slip', '01', 27)).toBe('V01AA');
  expect(documentPrefix('credit_note', '01', 702)).toBe('C01ZZ');
  expect(documentPrefix('receipt', '01', 703)).toBe('R01AAA');
});

it('ติดตั้ง 2,000 ครั้งได้ส่วนหน้าไม่ซ้ำกัน', () => {
  const prefixes = Array.from({ length: 2000 }, (_, index) =>
    documentPrefix('receipt', '01', index + 1),
  );
  expect(new Set(prefixes).size).toBe(2000);
});

it('ครั้งที่ติดตั้งต้องเป็นจำนวนเต็มตั้งแต่ 1', () => {
  for (const wrong of [0, -1, 1.5, Number.NaN]) {
    expect(() => documentPrefix('receipt', '01', wrong)).toThrow(RangeError);
  }
});

it('เลขเติมศูนย์ให้ครบ 6 หลัก และยาวต่อได้เมื่อเกิน', () => {
  expect(formatDocumentNo('R01A', 593)).toBe('R01A-000593');
  expect(formatDocumentNo('R01A', 999_999)).toBe('R01A-999999');
  expect(formatDocumentNo('R01A', 1_000_000)).toBe('R01A-1000000');
});
