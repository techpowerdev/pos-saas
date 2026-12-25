import { describe, expect, it } from 'vitest';
import { receivePayment } from '../selling/index.ts';
import {
  cashDifference,
  expectedCash,
  type ShiftOrder,
  sumCash,
  sumShiftSales,
} from './shift-cash.ts';

type Method = ShiftOrder['payments'][number]['method'];
const order = (totalSatang: number, ...payments: [Method, number][]): ShiftOrder => ({
  totalSatang,
  payments: payments.map(([method, amountSatang]) => ({ method, amountSatang })),
});

describe('ตารางตัวอย่างใน spec D2', () => {
  it.each([
    { name: 'ไม่มีบิล', float: 100_000, orders: [], counted: 100_000, expected: 100_000, diff: 0 },
    {
      name: 'เงินที่ยื่นไม่นับ',
      float: 100_000,
      orders: [order(17_000, ['cash', 17_000])],
      counted: 117_000,
      expected: 117_000,
      diff: 0,
    },
    {
      name: 'โอนกับเงินสด',
      float: 100_000,
      orders: [order(17_000, ['transfer', 10_000], ['cash', 7000])],
      counted: 105_000,
      expected: 107_000,
      diff: -2000,
    },
    {
      name: 'มีเศษสตางค์',
      float: 0,
      orders: [order(13_230, ['cash', 13_230])],
      counted: 13_250,
      expected: 13_230,
      diff: 20,
    },
    {
      name: 'บิล 0 บาท',
      float: 50_000,
      orders: [order(0)],
      counted: 50_000,
      expected: 50_000,
      diff: 0,
    },
  ])('$name', ({ float, orders, counted, expected, diff }) => {
    const sales = sumShiftSales(orders);
    const expectedSatang = expectedCash({
      openingFloatSatang: float,
      cashSalesSatang: sales.receivedSatang.cash,
    });
    expect(sales.billCount).toBe(orders.length);
    expect(expectedSatang).toBe(expected);
    expect(cashDifference({ countedSatang: counted, expectedSatang })).toBe(diff);
  });
});

it('รวมธนบัตรและเหรียญเป็นสตางค์', () => {
  expect(sumCash({})).toBe(0);
  expect(sumCash({ 100000: 2, 2000: 8, 50: 3, 25: 1 })).toBe(216_175);
});

it('บิลสุ่ม 500 ใบ ผลรวมทุกวิธีเท่ากับยอดขาย และเงินทอนไม่อยู่ในยอด', () => {
  let state = 7;
  const random = (max: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % max;
  };
  const methods: Method[] = ['cash', 'promptpay', 'transfer', 'card'];
  const orders = Array.from({ length: 500 }, () => {
    const totalSatang = random(100_000);
    const payments: NonNullable<ReturnType<typeof receivePayment>>[] = [];
    let left = totalSatang;
    while (left > 0) {
      const method = methods[random(4)] ?? 'cash';
      const part = payments.length > 5 ? left : 1 + random(left);
      const offeredSatang = method === 'cash' ? part + random(5000) : part;
      const payment = receivePayment({ totalSatang, payments, method, offeredSatang });
      if (!payment) throw new Error('รับเงินไม่ได้');
      payments.push(payment);
      left -= payment.amountSatang;
    }
    return { totalSatang, payments };
  });
  const { totalSatang, receivedSatang } = sumShiftSales(orders);
  const { cash, promptpay, transfer, card } = receivedSatang;
  expect(totalSatang).toBe(orders.reduce((sum, item) => sum + item.totalSatang, 0));
  expect(cash + promptpay + transfer + card).toBe(totalSatang);
});
