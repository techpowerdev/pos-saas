import { describe, expect, it } from 'vitest';
import { type BillLineInput, calculateBill, type Discount } from './bill.ts';
import { exceedsDiscountCap } from './discount-cap.ts';
import { createRandom, randomBillInput } from './random-bill.test-helper.ts';

const item = (unitPriceSatang: number, discount?: Discount): BillLineInput => ({
  unitPriceSatang,
  modifiersSatang: 0,
  qtyMilli: 1000,
  taxCategory: 'vat',
  ...(discount && { discount }),
});
const amount = (satang: number): Discount => ({ type: 'amount', satang });
const percent = (bp: number): Discount => ({ type: 'percent', bp });
const exceeds = (lines: BillLineInput[], discount?: Discount, capBp = 1000) =>
  exceedsDiscountCap(
    calculateBill({ lines, vatRateBp: null, ...(discount && { discount }) }),
    capBp,
  );

describe('เพดาน 10% กับของ 100 บาทสองชิ้น', () => {
  const plain = item(10_000);
  it.each([
    ['ไม่ลดเลย', [plain, plain], undefined, false],
    ['ลดชิ้นแรก 10 บาท', [item(10_000, amount(1000)), plain], undefined, false],
    ['ลดชิ้นแรกเกินไป 1 สตางค์', [item(10_000, amount(1001)), plain], undefined, true],
    ['ลดชิ้นแรก 15 บาท', [item(10_000, amount(1500)), plain], undefined, true],
    ['ลดท้ายบิล 20 บาท', [plain, plain], amount(2000), false],
    ['ลดท้ายบิลเกินไป 1 สตางค์', [plain, plain], amount(2001), true],
    ['ลดซ้อนรายการกับท้ายบิล', [item(10_000, amount(1000)), plain], percent(1000), true],
    ['ลดซ้อนแต่รวมแล้วเท่าเพดาน', [item(10_000, amount(1000)), plain], amount(1000), false],
  ])('%s', (_name, lines, discount, expected) => {
    expect(exceeds(lines, discount)).toBe(expected);
  });
});

it('ลดทุกรายการเท่าเพดานพอดีไม่ถูกขออนุมัติเพราะเศษสตางค์', () => {
  // 10% ของ 5 สตางค์ปัดเป็น 1 รวมสามรายการได้ 3 แต่ 10% ของ 15 ปัดได้แค่ 2
  expect(exceeds(Array.from({ length: 3 }, () => item(5, percent(1000))))).toBe(false);
});

it('เพดาน 0% ลดไม่ได้แม้ 1 สตางค์ และเพดาน 100% ลดได้ทั้งบิล', () => {
  expect(exceeds([item(10_000)], undefined, 0)).toBe(false);
  expect(exceeds([item(10_000)], amount(1), 0)).toBe(true);
  expect(exceeds([item(10_000)], percent(10_000), 10_000)).toBe(false);
});

it.each([-1, 10_001, 0.5, Number.NaN])('ไม่รับเพดาน %s', (capBp) => {
  expect(() => exceeds([item(100)], undefined, capBp)).toThrow('invalid_rate');
});

it('ไม่รับส่วนลดติดลบที่ใช้หักกลบส่วนลดอื่น', () => {
  const line = { grossSatang: 10_000, lineDiscountSatang: -5000 };
  const plain = { grossSatang: 10_000, lineDiscountSatang: 0 };
  const check = (bill: Parameters<typeof exceedsDiscountCap>[0]) => () =>
    exceedsDiscountCap(bill, 1000);
  expect(check({ lines: [line, plain], billDiscountSatang: 6000 })).toThrow('invalid_amount');
  expect(check({ lines: [plain], billDiscountSatang: -1 })).toThrow('invalid_amount');
});

it('บิลสุ่ม: ลดเท่าเพดานพอดีผ่านเสมอ และเพิ่มอีก 1 สตางค์ต้องอนุมัติ', () => {
  const random = createRandom(4);
  for (let round = 0; round < 2000; round += 1) {
    const capBp = random.pick([0, 500, 1000, 2000]);
    const { lines } = randomBillInput(random);
    const plain = lines.map(({ discount: _discount, ...line }) => line);

    const everyLine = plain.map((line) => ({ ...line, discount: percent(capBp) }));
    expect(exceeds(everyLine, undefined, capBp)).toBe(false);
    const wholeBill = calculateBill({ lines: plain, discount: percent(capBp), vatRateBp: null });
    expect(exceedsDiscountCap(wholeBill, capBp)).toBe(false);

    const full = calculateBill({ lines: everyLine, vatRateBp: null });
    const roundedUp = Math.max(
      full.lines.reduce((total, line) => total + line.lineDiscountSatang, 0),
      wholeBill.billDiscountSatang,
    );
    const over = { ...wholeBill, billDiscountSatang: roundedUp + 1 };
    expect(exceedsDiscountCap(over, capBp)).toBe(true);
  }
});
