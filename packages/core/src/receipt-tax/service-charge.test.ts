import { describe, expect, it } from 'vitest';
import { type BillLineInput, calculateBill, serviceChargeOf } from './bill.ts';
import { createRandom } from './random-bill.test-helper.ts';
import { calculateRefund, type RefundLine } from './refund.ts';

const line = (baht: number, qty = 1): BillLineInput => ({
  unitPriceSatang: baht * 100,
  modifiersSatang: 0,
  qtyMilli: qty * 1000,
  taxCategory: 'vat',
});
const percent = (bp: number) => ({ type: 'percent', bp }) as const;
const TABLE = [line(95), line(180), line(15, 2), line(180)];

describe('ตัวอย่างใน spec R5', () => {
  it.each([
    ['ทั้งโต๊ะ', TABLE, 0, 1000, 4850, 53_350, 3490],
    ['ลดท้ายบิล 10%', TABLE, 1000, 1000, 4365, 48_015, 3141],
    ['แยกบิลแรก', [line(95), line(15)], 0, 1000, 1100, 12_100, 792],
    ['แยกบิลที่สอง', [line(180), line(15), line(180)], 0, 1000, 3750, 41_250, 2699],
    ['ไม่คิด', TABLE, 0, 0, 0, 48_500, 3173],
  ])('%s', (_name, lines, discountBp, serviceChargeBp, charge, totalSatang, vatSatang) => {
    const discount = percent(discountBp);
    const bill = calculateBill({ lines, discount, serviceChargeBp, vatRateBp: 700 });
    expect(bill).toMatchObject({ serviceChargeSatang: charge, totalSatang, vatSatang });
  });

  it('ยอดที่ไม่ได้คิดเท่ากับที่จะเก็บถ้าคิด', () => {
    const waived = calculateBill({ lines: TABLE, discount: percent(1000), vatRateBp: null });
    expect(serviceChargeOf(waived, 1000)).toBe(4365);
  });
});

/** บิลที่แยก 2 ถึง 10 ใบ รวมกันต่างจากบิลเดียวกี่สตางค์ */
function splitDifferences(priceUnitSatang: number, discountBp: number, serviceChargeBp: number) {
  const { int } = createRandom(5);
  const total = (lines: BillLineInput[]) =>
    calculateBill({ lines, discount: percent(discountBp), serviceChargeBp, vatRateBp: null })
      .totalSatang;
  return Array.from({ length: 20_000 }, () => {
    const parts = Array.from({ length: int(2, 10) }, () =>
      Array.from({ length: int(1, 4) }, () => ({
        ...line(0, int(1, 3)),
        unitPriceSatang: int(1, 400) * priceUnitSatang,
      })),
    );
    const split = parts.reduce((sum, part) => sum + total(part), 0);
    return { bills: parts.length, difference: split - total(parts.flat()) };
  });
}

describe('แยกบิลสุ่ม 20,000 โต๊ะ', () => {
  it.each([
    [0, 300],
    [0, 500],
    [0, 700],
    [0, 1000],
    [1000, 1000],
  ])('ราคาบาทเต็ม ลด %i ค่าบริการ %i รวมกันเท่าบิลเดียว', (discountBp, serviceChargeBp) => {
    const differences = splitDifferences(100, discountBp, serviceChargeBp);
    expect(differences.filter(({ difference }) => difference !== 0)).toEqual([]);
  });

  it('ราคามีเศษสตางค์ต่างกันไม่เกินครึ่งสตางค์ต่อบิล บวกอีกครึ่งสตางค์', () => {
    const over = splitDifferences(25, 0, 1000).filter(
      ({ bills, difference }) => Math.abs(difference) > (bills + 1) / 2,
    );
    expect(over).toEqual([]);
  });
});

it('ทยอยคืนทีละชิ้นได้ค่าบริการคืนด้วย รวมแล้วเท่ายอดบิล', () => {
  const bill = calculateBill({
    lines: [line(95), line(33, 3)],
    discount: percent(500),
    serviceChargeBp: 1000,
    vatRateBp: 700,
  });
  const refunded: RefundLine[] = [];
  for (const lineNo of [2, 1, 2, 2]) {
    refunded.push(...calculateRefund(bill, refunded, [{ lineNo, qtyMilli: 1000 }]).lines);
  }
  expect(bill.serviceChargeSatang).toBeGreaterThan(0);
  expect(refunded.reduce((total, { netSatang }) => total + netSatang, 0)).toBe(bill.totalSatang);
});
