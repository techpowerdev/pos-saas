import { describe, expect, it } from 'vitest';
import { parseLegalText, parseSpans } from './legal-text.ts';

const plain = (text: string) => [{ text, isBold: false }];

describe('ข้อความของข้อตกลง', () => {
  it('แยกหัวข้อ ย่อหน้า รายการ และเลขข้อที่พิมพ์มา', () => {
    const text = '# ชื่อ\n\n## 1. หัวข้อ\nบรรทัดหนึ่ง\n3. ข้อสาม\n\n- ก\n* ข\n\n---\n\n- ค';
    expect(parseLegalText(text)).toEqual([
      { type: 'heading', level: 1, content: plain('ชื่อ') },
      { type: 'heading', level: 2, content: plain('1. หัวข้อ') },
      { type: 'paragraph', content: plain('บรรทัดหนึ่ง') },
      { type: 'paragraph', content: plain('3. ข้อสาม') },
      { type: 'list', items: [plain('ก'), plain('ข')] },
      { type: 'list', items: [plain('ค')] },
    ]);
  });

  it('ตัวหนา เครื่องหมายที่ไม่มีคู่ และเครื่องหมายที่ใส่ \\ นำหน้า', () => {
    expect(parseSpans('ก **ข** ค')).toEqual([
      { text: 'ก ', isBold: false },
      { text: 'ข', isBold: true },
      { text: ' ค', isBold: false },
    ]);
    expect(parseSpans('ดอก** เดียว')).toEqual(plain('ดอก** เดียว'));
    expect(parseSpans('1\\. \\*\\*ไม่หนา\\*\\* C:\\ก')).toEqual(plain('1. **ไม่หนา** C:\\ก'));
  });

  it('ตารางเก็บทุกช่อง แม้จำนวนช่องไม่เท่ากัน', () => {
    expect(parseLegalText('| ก | ข |\n|---|:-:|\n| 1 | 2 \\| 3 | 4 |\n| 5\nจบ')).toEqual([
      {
        type: 'table',
        header: [plain('ก'), plain('ข'), []],
        rows: [
          [plain('1'), plain('2 | 3'), plain('4')],
          [plain('5'), [], []],
        ],
      },
      { type: 'paragraph', content: plain('จบ') },
    ]);
    expect(parseLegalText('| ก | ข |\n|---|---|')).toEqual([
      { type: 'table', header: [[], []], rows: [[plain('ก'), plain('ข')]] },
    ]);
    expect(parseLegalText('| ก |\n|---|\n| ท้าย\\')).toEqual([
      { type: 'table', header: [plain('ก')], rows: [[plain('ท้าย\\')]] },
    ]);
    expect(parseLegalText('| ไม่ใช่ตาราง |')).toEqual([
      { type: 'paragraph', content: plain('| ไม่ใช่ตาราง |') },
    ]);
  });

  it('แท็ก HTML และลิงก์อันตรายเป็นข้อความธรรมดา', () => {
    for (const text of [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '[กดที่นี่](javascript:alert(1))',
    ]) {
      expect(parseLegalText(text)).toEqual([{ type: 'paragraph', content: plain(text) }]);
    }
  });
});
