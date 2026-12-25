import { describe, expect, it } from 'vitest';
import { type BillLineInput, calculateBill } from '../receipt-tax/index.ts';
import {
  averageBill,
  dayGrossProfit,
  fillHours,
  netSales,
  type SalesGroup,
  sumGrossProfit,
} from './sales-report.ts';
import {
  countDays,
  daysInRange,
  periodRange,
  rangeProblem,
  salesReportQuerySchema,
} from './sales-report-contract.ts';

type Line = BillLineInput & { costSatang: number | null };
const line = (price: number, costSatang: number | null, change: Partial<Line> = {}): Line => ({
  unitPriceSatang: price,
  modifiersSatang: 0,
  qtyMilli: 1000,
  taxCategory: 'vat',
  costSatang,
  ...change,
});

/** รวมบิลแบบเดียวกับที่ฐานข้อมูลรวมให้ */
function groupOf(bills: Line[][], vatRateBp: number | null): SalesGroup {
  const group = {
    vatRateBp,
    totalSatang: 0,
    vatSatang: 0,
    costMilliSatang: 0,
    costedLineCount: 0,
    uncostedVatableSatang: 0,
    uncostedExemptSatang: 0,
  };
  for (const lines of bills) {
    const bill = calculateBill({ vatRateBp, lines });
    group.totalSatang += bill.totalSatang;
    group.vatSatang += bill.vatSatang;
    for (const [index, { costSatang, qtyMilli, taxCategory }] of lines.entries()) {
      const net = bill.lines[index]?.netSatang ?? 0;
      if (costSatang !== null) {
        group.costMilliSatang += costSatang * qtyMilli;
        group.costedLineCount += 1;
      } else if (taxCategory === 'vat') group.uncostedVatableSatang += net;
      else group.uncostedExemptSatang += net;
    }
  }
  return group;
}

describe('ตารางตัวอย่างใน spec E1', () => {
  it.each([
    {
      name: '1 ไม่จด VAT',
      rate: null,
      bills: [[line(12_000, 4500)], [line(8000, 3000)]],
      profit: 12_500,
    },
    { name: '2 จด VAT', rate: 700, bills: [[line(10_700, 4000)]], profit: 6000 },
    {
      name: '3 บางรายการไม่มีต้นทุน',
      rate: 700,
      bills: [[line(10_700, 4000), line(10_700, null)]],
      profit: 6000,
    },
    {
      name: '5 ลดทั้งบิล',
      rate: null,
      bills: [[line(5000, 2000, { discount: { type: 'amount', satang: 5000 } })]],
      profit: -2000,
    },
    { name: '7 ไม่มีต้นทุนเลย', rate: null, bills: [[line(5000, null)]], profit: null },
  ])('$name', ({ rate, bills, profit }) => {
    expect(dayGrossProfit([groupOf(bills, rate)])).toBe(profit);
  });

  it('1, 5, 6 และ 8 เฉลี่ยต่อบิล', () => {
    expect(averageBill(20_000, 2)).toBe(10_000);
    expect(averageBill(0, 1)).toBe(0);
    expect(averageBill(10_000, 3)).toBe(3333);
    expect(averageBill(20_000, 3)).toBe(6667);
    expect(averageBill(0, 0)).toBeNull();
  });
});

describe('กำไรขั้นต้น', () => {
  it('ไม่มีบิลบอกกำไรไม่ได้ และต้นทุน 0 ถือว่ารู้ต้นทุน', () => {
    expect(dayGrossProfit([])).toBeNull();
    expect(dayGrossProfit([groupOf([[line(5000, 0)]], null)])).toBe(5000);
  });

  it('วันที่อัตรา VAT เปลี่ยนรวมได้ และสินค้ายกเว้น VAT ที่ไม่มีต้นทุนไม่ถูกหัก VAT', () => {
    const before = groupOf([[line(10_000, 4000)]], null);
    const after = groupOf([[line(10_700, 4000), line(3000, null, { taxCategory: 'exempt' })]], 700);
    expect(dayGrossProfit([before, after])).toBe(6000 + 6000);
  });

  it('บิลสุ่มที่ทุกรายการมีต้นทุน เท่ากับการคิดทีละบิล', () => {
    let seed = 7;
    const random = (max: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % max;
    };
    for (let round = 0; round < 200; round += 1) {
      const rate = random(2) === 0 ? null : 700;
      const bills = Array.from({ length: 1 + random(20) }, () =>
        Array.from({ length: 1 + random(4) }, () =>
          line(random(50_000), random(20_000), {
            // จำนวนเต็มทำให้ต้นทุนต่อบิลไม่มีเศษ จึงเทียบกันได้ตรงสตางค์
            qtyMilli: (1 + random(5)) * 1000,
            taxCategory: random(3) === 0 ? 'exempt' : 'vat',
            discount: { type: 'percent', bp: random(3000) },
          }),
        ),
      );
      const expected = bills.reduce((total, lines) => {
        const bill = calculateBill({ vatRateBp: rate, lines });
        const cost = lines.reduce(
          (sum, item) => sum + ((item.costSatang ?? 0) * item.qtyMilli) / 1000,
          0,
        );
        return total + bill.totalSatang - bill.vatSatang - cost;
      }, 0);
      expect(dayGrossProfit([groupOf(bills, rate)])).toBe(expected);
    }
  });

  it('ต้นทุนของที่ขายตามน้ำหนักปัดครั้งเดียวต่อวัน', () => {
    const weighed = [line(1000, 333, { qtyMilli: 500 })];
    // 166.5 สองครั้งคือ 333 ถ้าปัดทีละรายการจะได้ 334
    expect(dayGrossProfit([groupOf([weighed, weighed], null)])).toBe(1000 - 333);
  });

  it('หักใบคืนของวันนั้น และได้ต้นทุนคืนเฉพาะของที่กลับเข้าสต๊อก', () => {
    const sales = [groupOf([[line(10_700, 4000)], [line(10_700, 4000)]], 700)];
    const restocked = groupOf([[line(10_700, 4000)]], 700);
    const discarded = { ...restocked, costMilliSatang: 0 };
    expect(dayGrossProfit(sales)).toBe(12_000);
    expect(dayGrossProfit(sales, [restocked])).toBe(6000);
    expect(dayGrossProfit(sales, [discarded])).toBe(2000);
    // วันที่มีแต่ใบคืนของบิลเก่า
    expect(dayGrossProfit([], [restocked])).toBe(-6000);
    expect(dayGrossProfit([], [groupOf([[line(10_700, null)]], 700)])).toBeNull();
  });

  it('รวมหลายวันโดยข้ามวันที่บอกไม่ได้', () => {
    expect(sumGrossProfit([100, null, -30])).toBe(70);
    expect(sumGrossProfit([null, null])).toBeNull();
    expect(sumGrossProfit([])).toBeNull();
  });
});

it('ยอดสุทธิของตัวอย่าง 7 และ 8 ใน spec D3', () => {
  expect(netSales({ totalSatang: 50_000, refundSatang: 20_000 })).toBe(30_000);
  expect(netSales({ totalSatang: 0, refundSatang: 8000 })).toBe(-8000);
});

describe('ชั่วโมงของวันที่ขาย', () => {
  it('เติมชั่วโมงที่ว่าง และชั่วโมงหลังเที่ยงคืนอยู่ท้ายเมื่อร้านตัดวันตอนตี 4', () => {
    const at = (hour: number, totalSatang: number) => ({ hour, totalSatang });
    expect(fillHours([at(9, 5), at(7, 3)], 0)).toEqual([at(7, 3), at(8, 0), at(9, 5)]);
    expect(fillHours([at(1, 5), at(22, 3)], 4)).toEqual([at(22, 3), at(23, 0), at(0, 0), at(1, 5)]);
    expect(fillHours([], 0)).toEqual([]);
  });
});

describe('ช่วงวันที่', () => {
  it('แปลงช่วงสำเร็จรูปจากวันที่ขายของร้าน', () => {
    expect(periodRange('today', '2027-01-01')).toEqual({ from: '2027-01-01', to: '2027-01-01' });
    expect(periodRange('yesterday', '2027-01-01')).toEqual({
      from: '2026-12-31',
      to: '2026-12-31',
    });
    expect(periodRange('last_7_days', '2027-01-01')).toEqual({
      from: '2026-12-26',
      to: '2027-01-01',
    });
    expect(periodRange('this_month', '2026-12-25')).toEqual({
      from: '2026-12-01',
      to: '2026-12-25',
    });
  });

  it('นับวันแรกและวันสุดท้าย', () => {
    const range = { from: '2028-02-28', to: '2028-03-01' };
    expect(countDays(range)).toBe(3);
    expect(daysInRange(range)).toEqual(['2028-02-28', '2028-02-29', '2028-03-01']);
  });

  it.each([
    ['2026-12-20', '2026-12-25', null],
    ['2026-10-01', '2026-12-31', null],
    ['2026-09-30', '2026-12-31', 'ไม่เกิน 92 วัน'],
    ['2026-12-26', '2026-12-25', 'วันเริ่มต้องไม่อยู่หลัง'],
    ['2569-12-25', '2569-12-25', 'ค.ศ.'],
    ['2026-12-25', '2569-12-25', 'ค.ศ.'],
    ['', '2026-12-25', 'ให้ครบ'],
    ['2026-02-30', '2026-03-01', 'ให้ครบ'],
  ])('%s ถึง %s', (from, to, problem) => {
    const found = rangeProblem({ from, to });
    if (problem === null) expect(found).toBeNull();
    else expect(found).toContain(problem);
    expect(salesReportQuerySchema.safeParse({ from, to }).success).toBe(problem === null);
  });

  it('รับช่วงสำเร็จรูปหรือวันที่ อย่างใดอย่างหนึ่ง', () => {
    const isValid = (query: object) => salesReportQuerySchema.safeParse(query).success;
    expect(isValid({ period: 'today' })).toBe(true);
    expect(isValid({ period: 'forever' })).toBe(false);
    expect(isValid({})).toBe(false);
    expect(isValid({ period: 'today', from: '2026-12-25', to: '2026-12-25' })).toBe(false);
  });
});
