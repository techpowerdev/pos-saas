import { describe, expect, it } from 'vitest';
import { calculateBill } from './bill.ts';
import { createRandom, randomBillInput } from './random-bill.test-helper.ts';
import { calculateRefund, type RefundQuantity } from './refund.ts';

const line = { modifiersSatang: 0, qtyMilli: 1000, taxCategory: 'vat' } as const;
const bill = calculateBill({
  vatRateBp: 700,
  discount: { type: 'amount', satang: 1000 },
  lines: [
    { ...line, unitPriceSatang: 3300, qtyMilli: 3000 },
    { ...line, unitPriceSatang: 5000, taxCategory: 'exempt' },
  ],
});

it('คืนทีละชิ้นจนหมด รวมได้เท่าบิลเดิม', () => {
  const one = { lineNo: 1, qtyMilli: 1000 };
  const refunds = [
    calculateRefund(bill, [], [one]),
    calculateRefund(bill, [one], [one]),
    calculateRefund(bill, [one, one], [{ lineNo: 2, qtyMilli: 1000 }, one]),
  ];
  const total = (key: 'totalSatang' | 'vatableGrossSatang' | 'exemptSatang' | 'vatSatang') =>
    refunds.reduce((value, refund) => value + refund[key], 0);
  expect(total('totalSatang')).toBe(13900);
  expect(total('vatableGrossSatang')).toBe(bill.vatableGrossSatang);
  expect(total('exemptSatang')).toBe(bill.exemptSatang);
  expect(total('vatSatang')).toBe(bill.vatSatang);
  expect(refunds[2]?.lines.map((item) => item.lineNo)).toEqual([1, 2]);
});

it('คืนบางส่วนได้ยอดตามการปัดของจำนวนที่เหลือ', () => {
  const source = calculateBill({
    vatRateBp: 700,
    discount: { type: 'amount', satang: 50 },
    lines: [{ ...line, unitPriceSatang: 350, qtyMilli: 3000 }],
  });
  const one = { lineNo: 1, qtyMilli: 1000 };
  expect(calculateRefund(source, [], [one]).totalSatang).toBe(333);
  expect(calculateRefund(source, [one], [one]).totalSatang).toBe(334);
});

it('ร้านไม่จด VAT คืนเงินโดยไม่มียอด VAT', () => {
  const plain = calculateBill({ vatRateBp: null, lines: [{ ...line, unitPriceSatang: 5000 }] });
  expect(calculateRefund(plain, [], [{ lineNo: 1, qtyMilli: 1000 }])).toMatchObject({
    totalSatang: 5000,
    vatableGrossSatang: 0,
    exemptSatang: 0,
    vatSatang: 0,
  });
});

describe('คืนไม่ได้', () => {
  it.each([
    ['เกินที่ซื้อ', [], [{ lineNo: 1, qtyMilli: 3001 }], 'refund_exceeds_remaining'],
    [
      'เกินที่เหลือ',
      [{ lineNo: 1, qtyMilli: 2500 }],
      [{ lineNo: 1, qtyMilli: 1000 }],
      'refund_exceeds_remaining',
    ],
    ['ไม่มีรายการนี้ในบิล', [], [{ lineNo: 3, qtyMilli: 1000 }], 'unknown_line'],
    ['จำนวน 0', [], [{ lineNo: 1, qtyMilli: 0 }], 'invalid_quantity'],
    ['ไม่ได้เลือกรายการ', [], [], 'no_refund_lines'],
    [
      'รายการซ้ำ',
      [],
      [
        { lineNo: 1, qtyMilli: 1000 },
        { lineNo: 1, qtyMilli: 1000 },
      ],
      'duplicate_line',
    ],
  ])('%s', (_name, refunded, request, code) => {
    expect(() => calculateRefund(bill, refunded, request)).toThrow(
      expect.objectContaining({ code }),
    );
  });

  it('สูตรรุ่นที่ไม่รู้จัก', () => {
    expect(() =>
      calculateRefund({ ...bill, calcVersion: 2 }, [], [{ lineNo: 1, qtyMilli: 1000 }]),
    ).toThrow(expect.objectContaining({ code: 'unknown_calc_version' }));
  });
});

it('บิลสุ่ม 20,000 ใบ ทยอยคืนจนหมดแล้วเงินและ VAT เท่าบิลเดิม', () => {
  const random = createRandom(3);
  for (let round = 0; round < 20_000; round += 1) {
    const source = calculateBill(randomBillInput(random));
    const remaining = source.lines.map((item) => item.qtyMilli);
    const refunded: RefundQuantity[] = [];
    const totals = { totalSatang: 0, vatableGrossSatang: 0, exemptSatang: 0, vatSatang: 0 };
    const keys = Object.keys(totals) as (keyof typeof totals)[];
    while (remaining.some((qty) => qty > 0)) {
      const request = remaining.flatMap((qty, index) => {
        const qtyMilli = random.pick([0, qty, random.int(0, qty)]);
        return qtyMilli > 0 ? [{ lineNo: index + 1, qtyMilli }] : [];
      });
      if (request.length === 0) continue;
      const refund = calculateRefund(source, refunded, request);
      for (const key of keys) {
        if (refund[key] < 0) expect.fail(`ติดลบ: ${JSON.stringify({ source, refund })}`);
        totals[key] += refund[key];
      }
      for (const item of request)
        remaining[item.lineNo - 1] = (remaining[item.lineNo - 1] ?? 0) - item.qtyMilli;
      refunded.push(...request);
    }
    const wrong = keys.find((key) => totals[key] !== source[key]);
    if (wrong) expect.fail(`${wrong} ไม่ตรง: ${JSON.stringify({ source, totals })}`);
  }
});
