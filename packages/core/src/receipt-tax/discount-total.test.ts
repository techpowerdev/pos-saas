import { expect, it } from 'vitest';
import { calculateBill } from './bill.ts';
import { discountTotals } from './discount-total.ts';
import { createRandom, randomBillInput } from './random-bill.test-helper.ts';

it('บิลสุ่ม: ราคาเต็มลบส่วนลดรวมเท่ากับยอดสุทธิก่อนค่าบริการ', () => {
  const random = createRandom(24);
  for (let round = 0; round < 2000; round += 1) {
    const bill = calculateBill(randomBillInput(random));
    const { grossSatang, discountSatang } = discountTotals(bill);
    expect(grossSatang - discountSatang).toBe(bill.totalSatang - bill.serviceChargeSatang);
  }
});
