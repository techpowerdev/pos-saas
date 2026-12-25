import { describe, expect, it } from 'vitest';
import { formatBaht, formatPrice } from './format.ts';

describe('รูปแบบตัวเลขเงิน', () => {
  it('ยอดเงินมีทศนิยม 2 ตำแหน่งเสมอ', () => {
    expect([0, 5, 2975, 27_000, 123_456_789].map(formatBaht)).toEqual([
      '0.00',
      '0.05',
      '29.75',
      '270.00',
      '1,234,567.89',
    ]);
  });

  it('ยอดติดลบมีเครื่องหมายหน้าตัวเลขแม้ไม่ถึงหนึ่งบาท', () => {
    expect([-5, -2000, -123_450].map(formatBaht)).toEqual(['−0.05', '−20.00', '−1,234.50']);
  });

  it('ราคาเต็มบาทไม่แสดงทศนิยม', () => {
    expect([0, 6500, 1250, 100_000].map(formatPrice)).toEqual(['0', '65', '12.50', '1,000']);
  });
});
