import { calculateBill, shareEqually } from '@pos/core';
import { expect, it } from 'vitest';
import { testCartLine, testId } from '../storage-test-data.ts';
import type { CartLine, TicketCancel, TicketItem } from './database.ts';
import {
  billTotal,
  chooseItems,
  isSameOrder,
  mergeOrdered,
  onlyChosen,
  orderedTotal,
  payableItems,
  payableTotal,
  splitGroups,
  withRemaining,
} from './ticket-lines.ts';

const at = '2026-12-25T03:00:00.000Z';
const item = (n: number, line: Partial<CartLine> = {}): TicketItem => ({
  id: testId(20, n),
  ticketId: testId(19, 1),
  roundId: testId(21, n),
  position: 0,
  orderedBy: testId(12, 1),
  orderedAt: at,
  line: { ...testCartLine(1), ...line },
});
const cancel = (itemNo: number, qtyMilli: number): TicketCancel => ({
  id: crypto.randomUUID(),
  ticketId: testId(19, 1),
  itemId: testId(20, itemNo),
  qtyMilli,
  reason: 'wrong_order',
  cancelledBy: testId(12, 1),
  cancelledAt: at,
});
const quantities = (items: TicketItem[], cancels: TicketCancel[] = []) =>
  mergeOrdered(withRemaining(items, cancels)).map(({ id, qtyMilli }) => [id, qtyMilli]);

it('รวมชิ้นที่เหมือนกันจากทุกรอบเป็นแถวเดียว หักที่ยกเลิก', () => {
  expect(quantities([item(1, { qtyMilli: 2000 }), item(2)], [cancel(1, 1000)])).toEqual([
    [1, 2000],
  ]);
  expect(quantities([item(1), item(2)], [cancel(1, 1000), cancel(2, 1000)])).toEqual([]);
});

it('บิลเก็บเงินเฉพาะที่ยังไม่จ่าย และจำนวนที่เหลือไม่ติดลบ', () => {
  const settle = (itemNo: number, qtyMilli: number) => ({
    ...{ orderId: testId(15, 1), itemId: testId(20, itemNo), ticketId: testId(19, 1), qtyMilli },
  });
  const items = withRemaining(
    [item(1, { qtyMilli: 3000 }), item(2), item(3)],
    [cancel(1, 1000), cancel(3, 1000)],
    [settle(1, 1000), settle(3, 1000)],
  );
  expect(items.map(({ remainingMilli }) => remainingMilli)).toEqual([1000, 1000, 0]);
  expect(payableItems(items)).toEqual([
    { itemId: testId(20, 1), qtyMilli: 1000 },
    { itemId: testId(20, 2), qtyMilli: 1000 },
  ]);
});

it('ราคา ชื่อ หรือตัวเลือกต่างกันอยู่คนละแถว และของชั่งไม่รวมกัน', () => {
  const sweet = { modifiers: [{ id: testId(11, 1), name: 'หวาน', priceSatang: 0 }] };
  expect(
    quantities([item(1), item(2, { unitPriceSatang: 1100 }), item(3, sweet), item(4)]),
  ).toEqual([
    [1, 2000],
    [2, 1000],
    [3, 1000],
  ]);
  const weighed = { sellBy: 'weight', qtyMilli: 855 } as const;
  expect(quantities([item(1, weighed), item(2, weighed)])).toEqual([
    [1, 855],
    [2, 855],
  ]);
});

it('บิลที่คิดเงินต่างจากที่สั่งได้เฉพาะส่วนลด', () => {
  const [line] = mergeOrdered(withRemaining([item(1)], []));
  if (!line) throw new Error('ไม่มีรายการ');
  const same = (other: Partial<CartLine>) => isSameOrder([line], [{ ...line, ...other }]);
  expect(same({ discount: { type: 'amount', satang: 100 } })).toBe(true);
  expect(same({ qtyMilli: 2000 })).toBe(false);
  expect(same({ unitPriceSatang: 1 })).toBe(false);
  expect(isSameOrder([line], [])).toBe(false);
});

it('ยอดคือราคารวม VAT และไม่เดายอดของรายการที่อ่านไม่ได้', () => {
  expect(orderedTotal([])).toBe(0);
  expect(orderedTotal([testCartLine(1), testCartLine(2)])).toBe(3000);
  expect(orderedTotal([{ ...testCartLine(1), taxCategory: 'unknown' as never }])).toBeNull();
});

/** ตัวสุ่มที่ใช้ seed ผลจึงซ้ำได้ทุกครั้ง (Park–Miller) */
function createRandom(seed: number) {
  let state = seed;
  return (min: number, max: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return min + (state % (max - min + 1));
  };
}

/** แยกบิลแบบสุ่มจนจ่ายครบ คืนแถวของแต่ละบิล */
function splitAtRandom(rows: TicketItem[], int: (min: number, max: number) => number) {
  const settlements: { orderId: string; itemId: string; ticketId: string; qtyMilli: number }[] = [];
  const bills: CartLine[][] = [];
  for (;;) {
    const left = withRemaining(rows, [], settlements);
    const groups = splitGroups(left);
    if (groups.length === 0) return { bills, settlements };
    const isLast = bills.length === 9;
    const wanted = groups
      .flatMap((group) => group.rows)
      .map(({ key, line }) => {
        const pieces = line.qtyMilli / 1000;
        const isWhole = isLast || (line.sellBy === 'weight' && int(0, 1) === 1);
        const some = line.sellBy === 'weight' ? 0 : int(0, pieces) * 1000;
        return [key, isWhole ? line.qtyMilli : some] as const;
      });
    const chosen = chooseItems(groups, Object.fromEntries(wanted));
    if (chosen.length === 0) continue;
    const items = onlyChosen(left, chosen);
    if (!items) throw new Error('เลือกเกินที่เหลือ');
    bills.push(mergeOrdered(items));
    const orderId = testId(15, bills.length);
    settlements.push(...chosen.map((row) => ({ ...row, orderId, ticketId: testId(19, 1) })));
  }
}

const sumOf = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);

it('แยกบิลแบบสุ่ม 20,000 แบบ ยอดทุกบิลรวมกันเท่ากับทั้งโต๊ะ และทุกชิ้นถูกคิดเงินครั้งเดียว', () => {
  const int = createRandom(11);
  for (let round = 0; round < 20_000; round += 1) {
    const rows = Array.from({ length: int(1, 5) }, (_, index) => {
      const isWeighed = int(0, 3) === 0;
      const price = int(1, 3) * 777;
      const option = { id: testId(11, 1), name: 'ไข่ดาว', priceSatang: 555 };
      const hasOption = int(0, 2) === 0;
      const line = {
        sellBy: isWeighed ? ('weight' as const) : ('piece' as const),
        unitPriceSatang: price,
        qtyMilli: isWeighed ? int(1, 3000) : int(1, 4) * 1000,
        ...(hasOption && !isWeighed && { modifiers: [option], modifiersSatang: 555 }),
      };
      return { ...item(index + 1, line), tableName: String(int(1, 2)) };
    });
    const { bills, settlements } = splitAtRandom(rows, int);
    expect(sumOf(bills.map((lines) => orderedTotal(lines) ?? Number.NaN))).toBe(
      orderedTotal(mergeOrdered(withRemaining(rows, []))),
    );
    for (const { id, line } of rows) {
      const settled = settlements.filter(({ itemId }) => itemId === id);
      expect(sumOf(settled.map(({ qtyMilli }) => qtyMilli))).toBe(line.qtyMilli);
    }
  }
}, 60_000);

it('ลดเปอร์เซ็นต์เท่ากันทุกบิล รวมกันเท่ากับลดทั้งโต๊ะ เมื่อราคาเป็นบาทเต็ม', () => {
  const int = createRandom(12);
  for (let round = 0; round < 2000; round += 1) {
    const rows = Array.from({ length: int(1, 5) }, (_, index) =>
      item(index + 1, { unitPriceSatang: int(1, 300) * 100, qtyMilli: int(1, 4) * 1000 }),
    );
    const discount = { type: 'percent', bp: int(1, 50) * 100 } as const;
    const total = (lines: CartLine[]) =>
      calculateBill({ lines, vatRateBp: 700, discount }).totalSatang;
    const { bills } = splitAtRandom(rows, int);
    expect(sumOf(bills.map(total))).toBe(total(mergeOrdered(withRemaining(rows, []))));
  }
}, 60_000);

it('ชิ้นที่เหมือนกันคิดเงินจากรอบเก่าก่อน และแต่ละโต๊ะที่รวมกันเลือกแยกกันได้', () => {
  const rows = [
    { ...item(1), tableName: '1' },
    { ...item(2, { qtyMilli: 2000 }), tableName: '1' },
    { ...item(3), tableName: '5' },
  ];
  const groups = splitGroups(withRemaining(rows, []));
  expect(groups.map(({ tableName, rows }) => [tableName, rows[0]?.line.qtyMilli])).toEqual([
    ['1', 3000],
    ['5', 1000],
  ]);
  const [first, second] = groups.map(({ rows }) => rows[0]?.key ?? '');
  expect(chooseItems(groups, { [first ?? '']: 2000, [second ?? '']: 1000 })).toEqual([
    { itemId: testId(20, 1), qtyMilli: 1000 },
    { itemId: testId(20, 2), qtyMilli: 1000 },
    { itemId: testId(20, 3), qtyMilli: 1000 },
  ]);
});

it('รายการที่เลือกถูกจ่ายหรือยกเลิกไปแล้ว ใช้ต่อไม่ได้', () => {
  const items = withRemaining([item(1, { qtyMilli: 2000 }), item(2)], [cancel(1, 1000)]);
  expect(onlyChosen(items, [{ itemId: testId(20, 1), qtyMilli: 1000 }])).toHaveLength(1);
  expect(onlyChosen(items, [{ itemId: testId(20, 1), qtyMilli: 2000 }])).toBe(null);
  expect(onlyChosen(items, [{ itemId: testId(20, 9), qtyMilli: 1000 }])).toBe(null);
});

it('ยอดบนปุ่มแยกบิลที่รวมค่าบริการ รวมทุกบิลเท่ากับทั้งโต๊ะ และหารเท่ากันครบยอด', () => {
  const int = createRandom(13);
  for (let round = 0; round < 2000; round += 1) {
    const rows = Array.from({ length: int(1, 5) }, (_, index) =>
      item(index + 1, { unitPriceSatang: int(1, 300) * 100, qtyMilli: int(1, 4) * 1000 }),
    );
    const rule = { rateBp: [300, 500, 700, 1000][int(0, 3)] ?? 0, vatRateBp: 700 };
    const whole = payableTotal(withRemaining(rows, []), null, rule);
    const { bills } = splitAtRandom(rows, int);
    expect(sumOf(bills.map((lines) => billTotal(lines, rule) ?? Number.NaN))).toBe(whole);
    const shares = shareEqually(whole ?? 0, int(2, 10));
    if (shares) expect(sumOf(shares)).toBe(whole);
  }
}, 60_000);
