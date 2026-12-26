import { calculateBill, MoneyError } from '@pos/core';
import type { CartLine, TicketCancel, TicketItem } from './database.ts';

/** รายการที่สั่งแล้ว และจำนวนที่เหลือหลังยกเลิก */
export type OrderedItem = TicketItem & { remainingMilli: number };

/** จำนวนที่เหลือคือที่สั่งลบที่ยกเลิก (ADR R1-01) */
export function withRemaining(
  items: readonly TicketItem[],
  cancels: readonly TicketCancel[],
): OrderedItem[] {
  const cancelled = new Map<string, number>();
  for (const { itemId, qtyMilli } of cancels) {
    cancelled.set(itemId, (cancelled.get(itemId) ?? 0) + qtyMilli);
  }
  return items.map((item) => ({
    ...item,
    remainingMilli: item.line.qtyMilli - (cancelled.get(item.id) ?? 0),
  }));
}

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
