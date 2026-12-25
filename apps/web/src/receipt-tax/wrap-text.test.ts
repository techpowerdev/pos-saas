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

  it('ข้อความว่างยังได้หนึ่งบรรทัด', () => {
    expect(wrap('', 5)).toEqual(['']);
  });
});
