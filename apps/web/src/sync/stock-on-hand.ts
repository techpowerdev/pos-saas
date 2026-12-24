import { type StockMove, stockDelta, stockMoveSchema } from '@pos/core';
import type { JsonValue, Operation, StockSnapshot } from './database.ts';

/** สิ่งที่งานหนึ่งทำกับสินค้าหนึ่งตัว */
type Effect = { id: string; productId: string } & (
  | { reason: 'sale' | Exclude<StockMove['kind'], 'count'>; deltaMilli: number }
  | { reason: 'count'; countedMilli: number }
);

export type UnsentStock = Effect & { occurredAt: string };

export type LocalStock = {
  /** เวลาของยอดจากเซิร์ฟเวอร์ `null` คือยังไม่เคยได้ */
  asOf: string | null;
  onHand: ReadonlyMap<string, number>;
  /** งานในเครื่องที่ยังไม่ส่ง ใหม่สุดก่อน */
  unsent: readonly UnsentStock[];
};

type StockOperation = Pick<
  Operation,
  'opId' | 'seq' | 'pendingSeq' | 'type' | 'entityId' | 'occurredAt' | 'payload'
>;

/** จำนวนที่ขายของสินค้าที่ตัดสต๊อก งานจากแอปรุ่นอื่นที่อ่านไม่ได้แค่ไม่มีผลบนจอ */
function soldIn(payload: JsonValue): Map<string, number> {
  const sold = new Map<string, number>();
  const lines = (payload as { lines?: unknown } | null)?.lines;
  for (const line of Array.isArray(lines) ? lines : []) {
    const { productId, trackStock, qtyMilli } = (line ?? {}) as Record<string, unknown>;
    if (trackStock !== true || typeof productId !== 'string' || typeof qtyMilli !== 'number') {
      continue;
    }
    sold.set(productId, (sold.get(productId) ?? 0) + qtyMilli);
  }
  return sold;
}

function effectsOf({ opId, type, entityId, payload }: StockOperation): Effect[] {
  if (type === 'stock.move') {
    const move = stockMoveSchema.safeParse(payload).data;
    if (!move) return [];
    const { kind, productId, qtyMilli } = move;
    if (kind === 'count') {
      return [{ id: entityId, productId, reason: kind, countedMilli: qtyMilli }];
    }
    return [{ id: entityId, productId, reason: kind, deltaMilli: stockDelta(move) ?? 0 }];
  }
  if (type !== 'order.create') return [];
  return [...soldIn(payload)].map(([productId, qtyMilli]) => ({
    id: `${opId}/${productId}`,
    productId,
    reason: 'sale',
    deltaMilli: -qtyMilli,
  }));
}

/**
 * ยอดบนจอ = ยอดจากเซิร์ฟเวอร์ + ผลของงานที่ลำดับใหม่กว่าที่ยอดนั้นรวมแล้ว
 * งานที่ส่งแล้วแต่ยอดยังไม่มา จึงถูกหักครั้งเดียวพอดี `operations` เรียงตามลำดับ
 */
export function localStock(
  snapshot: StockSnapshot | undefined,
  operations: readonly StockOperation[],
): LocalStock {
  const onHand = new Map(Object.entries(snapshot?.onHand ?? {}));
  const unsent: UnsentStock[] = [];
  for (const operation of operations) {
    for (const effect of effectsOf(operation)) {
      const { productId } = effect;
      if (operation.pendingSeq !== undefined) {
        unsent.unshift({ ...effect, occurredAt: operation.occurredAt });
      }
      if (operation.seq <= (snapshot?.lastSeq ?? 0)) continue;
      if (effect.reason === 'count') onHand.set(productId, effect.countedMilli);
      else {
        // ไม่รู้ยอดตั้งต้น การบวกลบจึงไม่บอกอะไร
        const before = onHand.get(productId) ?? (snapshot ? 0 : null);
        if (before !== null) onHand.set(productId, before + effect.deltaMilli);
      }
    }
  }
  return { asOf: snapshot?.serverTime ?? null, onHand, unsent };
}

/** `null` คือยังไม่รู้ยอด ซึ่งต่างจาก 0 */
export const onHandOf = ({ asOf, onHand }: LocalStock, productId: string): number | null =>
  onHand.get(productId) ?? (asOf === null ? null : 0);
