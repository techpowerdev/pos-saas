import type { BillInput, Discount } from './bill.ts';

/** ตัวสุ่มที่ใช้ seed ผลจึงซ้ำได้ทุกครั้ง (mulberry32) */
export function createRandom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly [T, ...T[]]): T => items[int(0, items.length - 1)] ?? items[0];
  return { int, pick };
}

export type Random = ReturnType<typeof createRandom>;

export function randomBillInput({ int, pick }: Random): BillInput {
  const discount = (max: number): { discount?: Discount } =>
    pick([
      {},
      {},
      { discount: { type: 'amount', satang: int(0, max) } },
      { discount: { type: 'percent', bp: int(0, 11_000) } },
    ]);
  return {
    vatRateBp: pick([null, 700, 700, 1000]),
    serviceChargeBp: pick([0, 0, 1000, int(1, 3000)]),
    ...discount(100_000),
    lines: Array.from({ length: int(1, 8) }, () => ({
      unitPriceSatang: pick([0, int(1, 300), int(100, 200_000), int(1, 2_000_000_000)]),
      modifiersSatang: pick([0, 0, int(1, 5000)]),
      qtyMilli: pick([1000 * int(1, 9), int(1, 5000)]),
      taxCategory: pick(['vat', 'vat', 'exempt']),
      ...discount(5000),
    })),
  };
}
