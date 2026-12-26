import { expect, it } from 'vitest';
import { testCartLine, testId } from '../storage-test-data.ts';
import type { CartLine, TicketCancel, TicketItem } from './database.ts';
import {
  isSameOrder,
  mergeOrdered,
  orderedTotal,
  payableItems,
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
