import { describe, expect, it } from 'vitest';
import { wrapText } from './wrap-text.ts';

/** สระบนล่างและวรรณยุกต์ไม่กินความกว้าง */
const measure = (text: string) => text.replace(/\p{Mn}/gu, '').length;
const wrap = (text: string, width: number) => wrapText(text, width, measure);

describe('ตัดบรรทัดใบเสร็จ', () => {
  it('ตัดที่ขอบคำไทย และตัดช่องว่างหัวท้ายบรรทัด', () => {
    expect(wrap('น้ำดื่มขนาดใหญ่', 7)).toEqual(['น้ำดื่ม', 'ขนาดใหญ่']);
    expect(wrap('ice latte', 5)).toEqual(['ice', 'latte']);
  });

  it('คำที่ยาวกว่าบรรทัดไม่ล้น ไม่หาย และวรรณยุกต์ไม่หลุดจากพยัญชนะ', () => {
    expect(wrap('ABCDEFGHIJ', 4)).toEqual(['ABCD', 'EFGH', 'IJ']);
    const lines = wrap('กู้กู้กู้กู้กู้', 2);
    expect(lines.join('')).toBe('กู้กู้กู้กู้กู้');
    for (const line of lines) {
      expect(measure(line)).toBeLessThanOrEqual(2);
      expect(line).not.toMatch(/^\p{Mn}/u);
    }
  });

  it('สระหน้าไม่หลุดจากพยัญชนะ', () => {
    const word = 'เกเกแกแกโกโกใกใกไกไก';
    for (const width of [2, 3, 5]) {
      const lines = wrap(word, width);
      expect(lines.join('')).toBe(word);
      for (const line of lines) expect(line).not.toMatch(/[เแโใไ]$/);
    }
  });

  it('ไม้ยมกและไปยาลไม่ขึ้นบรรทัดใหม่ตัวเดียว', () => {
    expect(wrap('ขนมอื่น ๆ', 6)).toEqual(['ขนม', 'อื่น ๆ']);
    for (const line of wrap('ไปกรุงเทพฯ', 8)) expect(line).not.toMatch(/^ฯ/);
    expect(wrap('ๆ', 5)).toEqual(['ๆ']);
  });

  it('ข้อความว่างยังได้หนึ่งบรรทัด', () => {
    expect(wrap('', 5)).toEqual(['']);
  });
});
