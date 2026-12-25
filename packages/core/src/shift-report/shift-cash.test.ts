import { describe, expect, it } from 'vitest';
import { receivePayment } from '../selling/index.ts';
import {
  cashDifference,
  expectedCash,
  type ShiftOrder,
  sumCash,
  sumCashMovements,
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
      cashRefundsSatang: 0,
      ...sumCashMovements([]),
    });
    expect(sales.billCount).toBe(orders.length);
    expect(expectedSatang).toBe(expected);
    expect(cashDifference({ countedSatang: counted, expectedSatang })).toBe(diff);
  });
});

describe('ตารางตัวอย่างใน spec D5', () => {
  const move = (kind: 'pay_in' | 'pay_out', amountSatang: number) => ({ kind, amountSatang });
  it.each([
    [100_000, 311_000, [move('pay_out', 20_000)], 391_000, 391_000, 0],
    [100_000, 0, [move('pay_in', 50_000), move('pay_out', 8550)], 141_450, 141_450, 0],
    [100_000, 17_000, [move('pay_out', 200_000), move('pay_in', 180_000)], 97_000, 97_000, 0],
    [50_000, 0, [move('pay_out', 60_000)], 0, -10_000, 10_000],
  ])('ตั้งต้น %i ขาย %i', (openingFloatSatang, cashSalesSatang, moves, counted, expected, diff) => {
    const cash = sumCashMovements(moves);
    const drawer = { openingFloatSatang, cashSalesSatang, cashRefundsSatang: 0 };
    const expectedSatang = expectedCash({ ...drawer, ...cash });
    expect(expectedSatang).toBe(expected);
    expect(cashDifference({ countedSatang: counted, expectedSatang })).toBe(diff);
  });
});

describe('ตารางตัวอย่างใน spec D3', () => {
  it.each([
    ['1 ขายและคืนเงินสด', 100_000, 27_000, 6500, 120_500],
    ['2 ขายพร้อมเพย์แล้วคืนเงินสด', 50_000, 0, 10_000, 40_000],
    ['3 ขายเงินสดแล้วโอนคืน', 50_000, 10_000, 0, 60_000],
  ])('%s', (_name, openingFloatSatang, cashSalesSatang, cashRefundsSatang, expected) => {
    const drawer = { openingFloatSatang, cashSalesSatang, cashRefundsSatang };
    expect(expectedCash({ ...drawer, ...sumCashMovements([]) })).toBe(expected);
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

it('เงินเข้า-ออกสุ่ม 500 รายการ ยอดที่ควรมีเท่ากับการบวกลบทีละรายการ', () => {
  let state = 11;
  let running = 100_000;
  const moves = Array.from({ length: 500 }, () => {
    state = (state * 48_271) % 2_147_483_647;
    const kind = state % 2 === 0 ? ('pay_in' as const) : ('pay_out' as const);
    const amountSatang = 1 + (state % 99_991);
    running += kind === 'pay_in' ? amountSatang : -amountSatang;
    return { kind, amountSatang };
  });
  const drawer = { openingFloatSatang: 100_000, cashSalesSatang: 0, cashRefundsSatang: 0 };
  expect(expectedCash({ ...drawer, ...sumCashMovements(moves) })).toBe(running);
});
