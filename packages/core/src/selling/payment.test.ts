import { describe, expect, it } from 'vitest';
import { MAX_PAYMENTS, type PaymentAmount, paymentTotals, receivePayment } from './index.ts';

/** ตัวสุ่มที่ใช้ seed ผลจึงซ้ำได้ทุกครั้ง (Park–Miller) */
function createRandom(seed: number) {
  let state = seed;
  const int = (min: number, max: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return min + (state % (max - min + 1));
  };
  const pick = <T>(items: readonly [T, ...T[]]): T => items[int(0, items.length - 1)] ?? items[0];
  return { int, pick };
}

type Offer = [PaymentAmount['method'], number];

/** รับตามลำดับ หน่วยเป็นบาท */
function receiveAll(totalSatang: number, offers: Offer[]) {
  const payments: PaymentAmount[] = [];
  for (const [method, baht] of offers) {
    const offeredSatang = Math.round(baht * 100);
    const payment = receivePayment({ totalSatang, payments, method, offeredSatang });
    if (!payment) throw new Error('รับไม่ได้');
    payments.push(payment);
  }
  return { payments, totals: paymentTotals(totalSatang, payments) };
}

describe('ตารางตัวอย่างใน spec B5', () => {
  it.each<[string, number, Offer[], number[], number, number]>([
    ['1 เงินสดพอดี', 170, [['cash', 170]], [170], 0, 0],
    ['2 เงินสด 200', 170, [['cash', 200]], [170], 0, 30],
    ['3 ยอดมีสตางค์', 132.3, [['cash', 200]], [132.3], 0, 67.7],
    [
      '4 เงินสดแล้วโอน',
      170,
      [
        ['cash', 100],
        ['transfer', 70],
      ],
      [100, 70],
      0,
      0,
    ],
    [
      '5 โอนแล้วเงินสดเกิน',
      170,
      [
        ['transfer', 100],
        ['cash', 100],
      ],
      [100, 70],
      0,
      30,
    ],
    [
      '6 โอนสองคน',
      170,
      [
        ['transfer', 85],
        ['transfer', 85],
      ],
      [85, 85],
      0,
      0,
    ],
    ['7 เงินสดไม่พอ', 170, [['cash', 100]], [100], 70, 0],
    ['8 บิลศูนย์บาท', 0, [], [], 0, 0],
  ])('%s', (_name, total, offers, amounts, remaining, change) => {
    const { payments, totals } = receiveAll(Math.round(total * 100), offers);
    expect(payments.map(({ amountSatang }) => amountSatang)).toEqual(
      amounts.map((baht) => Math.round(baht * 100)),
    );
    expect(totals.remainingSatang).toBe(Math.round(remaining * 100));
    expect(totals.changeSatang).toBe(Math.round(change * 100));
  });
});

describe('รับไม่ได้', () => {
  const offer = (method: PaymentAmount['method'], offeredSatang: number, count = 0) =>
    receivePayment({
      totalSatang: 17_000,
      payments: Array.from({ length: count }, () => ({
        method: 'cash' as const,
        amountSatang: 100,
        tenderedSatang: 100,
      })),
      method,
      offeredSatang,
    });

  it('โอนและบัตรเกินยอดที่เหลือ แต่พอดีได้', () => {
    for (const method of ['transfer', 'card', 'promptpay'] as const) {
      expect(offer(method, 17_001)).toBeNull();
      expect(offer(method, 17_000)).toEqual({
        method,
        amountSatang: 17_000,
        tenderedSatang: null,
      });
    }
  });

  it('ไม่มียอด หรือบิลครบแล้ว', () => {
    expect(offer('cash', 0)).toBeNull();
    expect(
      receivePayment({ totalSatang: 0, payments: [], method: 'cash', offeredSatang: 100 }),
    ).toBeNull();
  });

  it('ครั้งสุดท้ายที่รับได้ต้องครบบิล', () => {
    expect(offer('cash', 100, MAX_PAYMENTS - 2)).not.toBeNull();
    expect(offer('cash', 100, MAX_PAYMENTS - 1)).toBeNull();
    expect(offer('cash', 17_000, MAX_PAYMENTS - 1)).toMatchObject({ amountSatang: 16_100 });
  });

  it.each([-1, 0.5, Number.NaN])('ยอด %s ไม่ใช่สตางค์จำนวนเต็ม', (value) => {
    expect(() => offer('cash', value)).toThrow('invalid_amount');
  });
});

it('ยอดสุ่ม รับหลายวิธีรวมกันเท่ายอดบิลเสมอ และทอนเฉพาะเงินสดที่เกิน', () => {
  const { int, pick } = createRandom(5);
  for (let round = 0; round < 2000; round += 1) {
    const totalSatang = pick([0, int(1, 500), int(1, 2_000_000)]);
    const payments: PaymentAmount[] = [];
    let handed = 0;
    while (paymentTotals(totalSatang, payments).remainingSatang > 0) {
      const { remainingSatang } = paymentTotals(totalSatang, payments);
      const method = pick(['cash', 'transfer', 'card', 'promptpay']);
      const isLast = payments.length === MAX_PAYMENTS - 1;
      const extra = method === 'cash' ? int(0, 100_000) : 0;
      const offeredSatang = isLast ? remainingSatang : int(1, remainingSatang + extra);
      const payment = receivePayment({ totalSatang, payments, method, offeredSatang });
      if (!payment) throw new Error('ต้องรับได้');
      payments.push(payment);
      handed += offeredSatang;
    }
    const totals = paymentTotals(totalSatang, payments);
    expect(totals.receivedSatang).toBe(totalSatang);
    expect(totals.changeSatang).toBe(handed - totalSatang);
    expect(payments.length).toBeLessThanOrEqual(MAX_PAYMENTS);
  }
});
