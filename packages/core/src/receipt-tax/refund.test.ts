import { describe, expect, it } from 'vitest';
import { type Bill, calculateBill, type TaxTotals } from './bill.ts';
import { createRandom, randomBillInput } from './random-bill.test-helper.ts';
import { calculateRefund, type RefundLine, type RefundQuantity, refundTax } from './refund.ts';

type Totals = TaxTotals & { totalSatang: number };
const NOTHING: Totals = { totalSatang: 0, vatableGrossSatang: 0, exemptSatang: 0, vatSatang: 0 };
const KEYS = Object.keys(NOTHING) as (keyof Totals)[];
const add = (a: Totals, b: Totals) => {
  const total = { ...a };
  for (const key of KEYS) total[key] += b[key];
  return total;
};
/** เซิร์ฟเวอร์รับใบคืนหนึ่งใบต่อจากยอดที่รับแล้ว */
const receive = (source: Bill, received: Totals, lines: readonly RefundLine[]): Totals => ({
  totalSatang: lines.reduce((total, { netSatang }) => total + netSatang, 0),
  ...refundTax(
    source,
    received,
    lines.map(({ lineNo, netSatang }) => ({
      netSatang,
      taxCategory: source.lines[lineNo - 1]?.taxCategory ?? 'vat',
    })),
  ),
});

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
  const refunded: RefundLine[] = [];
  let received = NOTHING;
  let lines: RefundLine[] = [];
  for (const request of [[one], [one], [{ lineNo: 2, qtyMilli: 1000 }, one]]) {
    lines = calculateRefund(bill, refunded, request).lines;
    refunded.push(...lines);
    received = add(received, receive(bill, received, lines));
  }
  expect(received.totalSatang).toBe(13900);
  for (const key of KEYS) expect(received[key]).toBe(bill[key]);
  expect(lines.map((item) => item.lineNo)).toEqual([1, 2]);
});

describe('ตารางตัวอย่างใน spec D3', () => {
  const one = { lineNo: 1, qtyMilli: 1000 };
  const amounts = (refunds: { totalSatang: number }[]) => refunds.map((item) => item.totalSatang);
  const three = calculateBill({
    vatRateBp: 700,
    discount: { type: 'amount', satang: 2 },
    lines: [{ ...line, unitPriceSatang: 3334, qtyMilli: 3000 }],
  });

  it('4 สามชิ้น 100.00 คืนทีละชิ้น', () => {
    const first = calculateRefund(three, [], [one]);
    const second = calculateRefund(three, first.lines, [one]);
    const third = calculateRefund(three, [...first.lines, ...second.lines], [one]);
    expect(amounts([first, second, third])).toEqual([3333, 3334, 3333]);
  });

  it('5 สองเครื่องคืนชิ้นแรกพร้อมกันโดยไม่รู้กัน แล้วคืนชิ้นสุดท้าย', () => {
    const first = calculateRefund(three, [], [one]);
    const second = calculateRefund(three, [], [one]);
    const third = calculateRefund(three, [...first.lines, ...second.lines], [one]);
    expect(amounts([first, second, third])).toEqual([3333, 3333, 3334]);
  });

  it('6 บิลที่ลดท้ายบิลคืนตามยอดหลังลด', () => {
    const discounted = calculateBill({
      vatRateBp: null,
      discount: { type: 'amount', satang: 1500 },
      lines: [
        { ...line, unitPriceSatang: 10_000 },
        { ...line, unitPriceSatang: 5000 },
      ],
    });
    expect(calculateRefund(discounted, [], [one]).totalSatang).toBe(9000);
  });
});

it('เป็นการยกเลิกบิลเฉพาะใบเดียวที่คืนครบทุกรายการ', () => {
  const all = bill.lines.map(({ qtyMilli }, index) => ({ lineNo: index + 1, qtyMilli }));
  const whole = calculateRefund(bill, [], all);
  expect([whole.kind, whole.totalSatang]).toEqual(['void', bill.totalSatang]);
  const first = calculateRefund(bill, [], [{ lineNo: 1, qtyMilli: 3000 }]);
  const rest = calculateRefund(bill, first.lines, [{ lineNo: 2, qtyMilli: 1000 }]);
  expect([first.kind, rest.kind]).toEqual(['refund', 'refund']);
});

it('คืนบางส่วนได้ยอดตามการปัดของจำนวนที่เหลือ', () => {
  const source = calculateBill({
    vatRateBp: 700,
    discount: { type: 'amount', satang: 50 },
    lines: [{ ...line, unitPriceSatang: 350, qtyMilli: 3000 }],
  });
  const one = { lineNo: 1, qtyMilli: 1000 };
  const first = calculateRefund(source, [], [one]);
  expect(first.totalSatang).toBe(333);
  expect(calculateRefund(source, first.lines, [one]).totalSatang).toBe(334);
});

it('ร้านไม่จด VAT คืนเงินโดยไม่มียอด VAT', () => {
  const plain = calculateBill({ vatRateBp: null, lines: [{ ...line, unitPriceSatang: 5000 }] });
  const { lines } = calculateRefund(plain, [], [{ lineNo: 1, qtyMilli: 1000 }]);
  expect(receive(plain, NOTHING, lines)).toEqual({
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
      [{ lineNo: 1, qtyMilli: 2500, netSatang: 0 }],
      [{ lineNo: 1, qtyMilli: 1000 }],
      'refund_exceeds_remaining',
    ],
    ['ไม่มีรายการนี้ในบิล', [], [{ lineNo: 3, qtyMilli: 1000 }], 'unknown_line'],
    ['จำนวน 0', [], [{ lineNo: 1, qtyMilli: 0 }], 'invalid_quantity'],
    [
      'เงินที่คืนไปแล้วติดลบ',
      [{ lineNo: 1, qtyMilli: 1000, netSatang: -1 }],
      [{ lineNo: 1, qtyMilli: 1000 }],
      'invalid_amount',
    ],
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

type Random = ReturnType<typeof createRandom>;
/** แบ่งบิลเป็นใบคืนหลายใบจนหมดทุกรายการ */
function splitRefunds(source: Bill, random: Random): RefundQuantity[][] {
  const left = source.lines.map((item) => item.qtyMilli);
  const requests: RefundQuantity[][] = [];
  while (left.some((qty) => qty > 0)) {
    const request = left.flatMap((qty, index) => {
      const qtyMilli = random.pick([0, qty, random.int(0, qty)]);
      return qtyMilli > 0 ? [{ lineNo: index + 1, qtyMilli }] : [];
    });
    for (const item of request)
      left[item.lineNo - 1] = (left[item.lineNo - 1] ?? 0) - item.qtyMilli;
    if (request.length > 0) requests.push(request);
  }
  return requests;
}

it('บิลสุ่ม 20,000 ใบ ทยอยคืนจนหมด ส่งสลับลำดับแล้วเงินและ VAT ยังเท่าบิลเดิม', () => {
  const random = createRandom(3);
  for (let round = 0; round < 20_000; round += 1) {
    const source = calculateBill(randomBillInput(random));
    const refunded: RefundLine[] = [];
    const slips = splitRefunds(source, random).map((request) => {
      const { lines } = calculateRefund(source, refunded, request);
      refunded.push(...lines);
      return lines;
    });
    const isShuffled = round % 2 === 1;
    let received = NOTHING;
    while (slips.length > 0) {
      const [lines = []] = slips.splice(isShuffled ? random.int(0, slips.length - 1) : 0, 1);
      const slip = receive(source, received, lines);
      if (KEYS.some((key) => slip[key] < 0)) {
        expect.fail(`ติดลบ: ${JSON.stringify({ source, slip })}`);
      }
      received = add(received, slip);
    }
    const wrong = KEYS.find((key) => received[key] !== source[key]);
    if (wrong) expect.fail(`${wrong} ไม่ตรง: ${JSON.stringify({ source, received })}`);
  }
});

it('สองใบที่คิดโดยไม่รู้กันและไม่คืนของซ้ำ รวมแล้วไม่เกินรายการ', () => {
  const random = createRandom(5);
  for (let round = 0; round < 20_000; round += 1) {
    const qty = random.int(2, 9000);
    const first = random.int(1, qty - 1);
    const second = random.int(1, qty - first);
    const source = { calcVersion: 1, lines: [{ qtyMilli: qty, netSatang: random.int(0, 50_000) }] };
    const [a, b] = [first, second].map(
      (qtyMilli) => calculateRefund(source, [], [{ lineNo: 1, qtyMilli }]).totalSatang,
    );
    expect((a ?? 0) + (b ?? 0)).toBeLessThanOrEqual(source.lines[0]?.netSatang ?? 0);
  }
});
