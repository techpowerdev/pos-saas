import { calculateBill, MoneyError, type TicketItemAmounts, unpaidMilli } from '@pos/core';
import type { CartLine, TicketCancel, TicketItem, TicketSettlement } from './database.ts';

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

/** ราคารวม VAT แล้ว ยอดจึงไม่ขึ้นกับอัตราของวันนี้ `null` คือแอปรุ่นนี้คิดไม่ได้ จึงห้ามเดายอด */
export function orderedTotal(lines: readonly CartLine[]): number | null {
  if (lines.length === 0) return 0;
  try {
    return calculateBill({ lines, vatRateBp: null }).totalSatang;
  } catch (error) {
    if (error instanceof MoneyError) return null;
    throw error;
  }
}
