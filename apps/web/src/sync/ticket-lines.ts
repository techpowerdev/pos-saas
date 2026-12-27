import {
  calculateBill,
  type Discount,
  MoneyError,
  type ServiceChargeRule,
  type TicketItemAmounts,
  tableServiceCharge,
  unpaidMilli,
} from '@pos/core';
import type { Cart, CartLine, TicketCancel, TicketItem, TicketSettlement } from './database.ts';

/** รายการที่สั่งแล้ว และจำนวนที่ยังไม่จ่าย */
export type OrderedItem = TicketItem &
  Pick<TicketItemAmounts, 'cancelledMilli' | 'settledMilli'> & { remainingMilli: number };

function sumByItem(rows: readonly { itemId: string; qtyMilli: number }[]): Map<string, number> {
  const sums = new Map<string, number>();
  for (const { itemId, qtyMilli } of rows) sums.set(itemId, (sums.get(itemId) ?? 0) + qtyMilli);
  return sums;
}

/** จำนวนที่ยังไม่จ่ายใช้สูตรเดียวกับเซิร์ฟเวอร์ (ADR R3-01) */
export function withRemaining(
  items: readonly TicketItem[],
  cancels: readonly TicketCancel[],
  settlements: readonly TicketSettlement[] = [],
): OrderedItem[] {
  const cancelled = sumByItem(cancels);
  const settled = sumByItem(settlements);
  return items.map((item) => {
    const orderedMilli = item.line.qtyMilli;
    const cancelledMilli = cancelled.get(item.id) ?? 0;
    const settledMilli = settled.get(item.id) ?? 0;
    const remainingMilli = unpaidMilli({ orderedMilli, cancelledMilli, settledMilli });
    return { ...item, cancelledMilli, settledMilli, remainingMilli };
  });
}

/** รายการที่บิลซึ่งคิดเงินตอนนี้ต้องเก็บเงิน */
export const payableItems = (items: readonly OrderedItem[]) =>
  items.flatMap(({ id, remainingMilli }) =>
    remainingMilli > 0 ? { itemId: id, qtyMilli: remainingMilli } : [],
  );

/** ชิ้นที่ต่างกันช่องใดช่องหนึ่งต้องอยู่คนละแถว */
const keyOf = ({ id: _id, qtyMilli: _qty, ...line }: CartLine) =>
  JSON.stringify([
    line.productId,
    line.name,
    line.unitName,
    line.taxCategory,
    line.unitPriceSatang,
    line.modifiersSatang,
    line.trackStock ?? null,
    (line.modifiers ?? []).map(({ id, name, priceSatang }) => [id, name, priceSatang]),
  ]);

/** แถวในบิลของโต๊ะ รวมชิ้นที่เหมือนกันจากทุกรอบ ส่วนของที่ชั่งแยกแถวเสมอ */
export function mergeOrdered(items: readonly OrderedItem[]): CartLine[] {
  const lines: CartLine[] = [];
  const pieces = new Map<string, number>();
  for (const { line, remainingMilli } of items) {
    if (remainingMilli <= 0) continue;
    const key = line.sellBy === 'piece' ? keyOf(line) : null;
    const index = key === null ? undefined : pieces.get(key);
    const same = index === undefined ? undefined : lines[index];
    if (index !== undefined && same) {
      lines[index] = { ...same, qtyMilli: same.qtyMilli + remainingMilli };
      continue;
    }
    if (key !== null) pieces.set(key, lines.length);
    lines.push({ ...line, id: lines.length + 1, qtyMilli: remainingMilli });
  }
  return lines;
}

/** บิลที่กำลังคิดเงินต้องเป็นของที่โต๊ะสั่งจริง ต่างได้เฉพาะส่วนลด */
export const isSameOrder = (ordered: readonly CartLine[], cart: readonly CartLine[]): boolean =>
  ordered.length === cart.length &&
  ordered.every((line, index) => {
    const other = cart[index];
    if (!other) return false;
    const { discount: _discount, ...rest } = other;
    return (
      line.sellBy === rest.sellBy && line.qtyMilli === rest.qtyMilli && keyOf(line) === keyOf(rest)
    );
  });

/** ค่าอาหารก่อนค่าบริการ `null` คือแอปรุ่นนี้คิดไม่ได้ จึงห้ามเดายอด */
export const orderedTotal = (lines: readonly CartLine[]): number | null =>
  billTotal(lines, { rateBp: 0, vatRateBp: null });

/** ยอดที่จะเก็บจากลูกค้ารวมค่าบริการ ราคารวม VAT แล้ว ยอดจึงไม่ขึ้นกับอัตรา VAT ของวันนี้ */
export function billTotal(
  lines: readonly CartLine[],
  rule: ServiceChargeRule,
  discount: Discount | null = null,
): number | null {
  if (lines.length === 0) return 0;
  const { serviceChargeBp } = tableServiceCharge(rule, lines);
  try {
    return calculateBill({ lines, vatRateBp: null, serviceChargeBp, ...(discount && { discount }) })
      .totalSatang;
  } catch (error) {
    if (error instanceof MoneyError) return null;
    throw error;
  }
}

/** รายการที่บิลหนึ่งคิดเงิน และจำนวนของแต่ละรายการ */
export type ChosenItem = { itemId: string; qtyMilli: number };

/** เฉพาะรายการที่เลือก `null` คือมีรายการที่ถูกจ่ายหรือยกเลิกไปแล้ว */
export function onlyChosen(
  items: readonly OrderedItem[],
  chosen: readonly ChosenItem[],
): OrderedItem[] | null {
  const wanted = new Map(chosen.map(({ itemId, qtyMilli }) => [itemId, qtyMilli]));
  const found = items.flatMap((item) => {
    const qtyMilli = wanted.get(item.id);
    return qtyMilli !== undefined && qtyMilli <= item.remainingMilli
      ? { ...item, remainingMilli: qtyMilli }
      : [];
  });
  return found.length === chosen.length ? found : null;
}

/** แถวที่เลือกแยกบิลได้ */
export type SplitRow<Item extends OrderedItem = OrderedItem> = {
  /** คงเดิมแม้เครื่องอื่นสั่งเพิ่มหรือยกเลิก */
  key: string;
  /** จำนวนคือที่ยังไม่จ่าย */
  line: CartLine;
  items: Item[];
};
export type SplitGroup<Item extends OrderedItem = OrderedItem> = {
  /** โต๊ะที่สั่ง `null` คือไม่รู้ เพราะสั่งจากแอปรุ่นก่อน */
  tableName: string | null;
  rows: SplitRow<Item>[];
};

/** แถวให้เลือก แยกตามโต๊ะที่สั่ง ลูกค้าของแต่ละโต๊ะที่รวมกันจึงเลือกคนละบิลได้ */
export function splitGroups<Item extends OrderedItem>(items: readonly Item[]): SplitGroup<Item>[] {
  const groups = new Map<string | null, Map<string, SplitRow<Item>>>();
  for (const item of items) {
    if (item.remainingMilli <= 0) continue;
    const tableName = item.tableName ?? null;
    const rows = groups.get(tableName) ?? new Map<string, SplitRow<Item>>();
    groups.set(tableName, rows);
    // ของที่ชั่งแบ่งไม่ได้และไม่รวมแถว
    const kind = item.line.sellBy === 'piece' ? keyOf(item.line) : item.id;
    const key = JSON.stringify([tableName, kind]);
    const row = rows.get(key) ?? { key, line: { ...item.line, qtyMilli: 0 }, items: [] };
    row.line = { ...row.line, qtyMilli: row.line.qtyMilli + item.remainingMilli };
    row.items.push(item);
    rows.set(key, row);
  }
  return [...groups].map(([tableName, rows]) => ({ tableName, rows: [...rows.values()] }));
}

/** รายการจริงของจำนวนที่เลือก ชิ้นที่เหมือนกันคิดเงินจากรอบเก่าก่อน */
export function chooseItems(
  groups: readonly SplitGroup[],
  wanted: Readonly<Record<string, number>>,
): ChosenItem[] {
  const chosen: ChosenItem[] = [];
  for (const { key, items } of groups.flatMap(({ rows }) => rows)) {
    let left = wanted[key] ?? 0;
    for (const { id, remainingMilli } of items) {
      const qtyMilli = Math.min(left, remainingMilli);
      if (qtyMilli > 0) chosen.push({ itemId: id, qtyMilli });
      left -= qtyMilli;
    }
  }
  return chosen;
}

/** ยอดที่จะเก็บเมื่อคิดเงินทั้งโต๊ะ รวมค่าบริการ และส่วนลดที่ใส่ค้างไว้ถ้ายังใช้ได้ */
export function payableTotal(
  items: readonly OrderedItem[],
  bill: Cart | null,
  rule: ServiceChargeRule,
): number | null {
  const lines = mergeOrdered(items);
  return bill && isSameOrder(lines, bill.lines)
    ? billTotal(bill.lines, rule, bill.discount)
    : billTotal(lines, rule);
}
