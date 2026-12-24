import { expect, it } from 'vitest';
import { type Bill, calculateBill } from './bill.ts';
import { createRandom, randomBillInput } from './random-bill.test-helper.ts';
import { verifyBill } from './verify.ts';

const amountKeys = <T extends object>(value: T) =>
  (Object.keys(value) as (keyof T & string)[]).filter(
    (key) => key.endsWith('Satang') && key !== 'unitPriceSatang' && key !== 'modifiersSatang',
  );
const nudge = <T extends object>(value: T, key: keyof T, by: number): T => ({
  ...value,
  [key]: Number(value[key]) + by,
});

it('บิลที่คิดด้วยสูตรนี้ผ่าน และแก้ยอดใดก็ตาม 1 สตางค์ไม่ผ่าน', () => {
  const random = createRandom(2);
  for (let round = 0; round < 1000; round += 1) {
    const bill = calculateBill(randomBillInput(random));
    // ผ่าน JSON เหมือนตอนส่งขึ้นเซิร์ฟเวอร์
    expect(verifyBill(JSON.parse(JSON.stringify(bill)))).toEqual([]);

    const tampered: Bill[] = [1, -1].flatMap((by) => [
      ...amountKeys(bill).map((key) => nudge(bill, key, by)),
      ...bill.lines.flatMap((line, index) =>
        amountKeys(line).map((key) => ({
          ...bill,
          lines: bill.lines.with(index, nudge(line, key, by)),
        })),
      ),
    ]);
    const missed = tampered.find((item) => verifyBill(item).length === 0);
    if (missed) expect.fail(`จับไม่ได้: ${JSON.stringify({ bill, missed })}`);
  }
});

const bill = calculateBill({
  vatRateBp: 700,
  lines: [{ unitPriceSatang: 10700, modifiersSatang: 0, qtyMilli: 1000, taxCategory: 'vat' }],
});

it('บอกชื่อช่องที่ไม่ตรง', () => {
  expect(verifyBill({ ...bill, vatSatang: 701 })).toEqual(['vatSatang']);
  const [line] = bill.lines;
  if (!line) throw new Error('ไม่มีรายการ');
  expect(verifyBill({ ...bill, lines: [{ ...line, netSatang: 1 }] })).toEqual([
    'lines.0.netSatang',
  ]);
  expect(verifyBill({ ...bill, lines: [{ ...line, taxCategory: 'exempt' }] })).toEqual([
    'vatableGrossSatang',
    'exemptSatang',
    'vatSatang',
  ]);
});

it('สูตรรุ่นที่ไม่รู้จัก หรือข้อมูลที่คิดไม่ได้ ไม่ตอบว่าผ่าน', () => {
  expect(verifyBill({ ...bill, calcVersion: 2 })).toEqual(['calcVersion']);
  expect(verifyBill({ ...bill, lines: [] })).toEqual(['lines']);
  const { serviceChargeBp: _, ...incomplete } = bill;
  expect(verifyBill(incomplete as Bill)).toEqual(['serviceChargeBp']);
  const lines = bill.lines.map((line) => ({ ...line, taxCategory: 'VAT' as never }));
  expect(verifyBill({ ...bill, lines })).toEqual(['lines.0.taxCategory']);
});
