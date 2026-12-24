import { MoneyError, type MoneyErrorCode } from './money-error.ts';

/** 100% ในหน่วย 1/10000 */
export const FULL_RATE_BP = 10_000;

/** เพดานอัตรา VAT และค่าบริการ 30% เท่ากับที่ฐานข้อมูลรับ */
const MAX_RATE_BP = 3000;

export function assertInteger(
  value: number,
  min: number,
  code: MoneyErrorCode,
  field: string,
): void {
  if (!Number.isSafeInteger(value) || value < min) throw new MoneyError(code, field);
}

export function assertRate(value: number, field: string): void {
  assertInteger(value, 0, 'invalid_rate', field);
  if (value > MAX_RATE_BP) throw new MoneyError('invalid_rate', field);
}

function toNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new MoneyError('amount_too_large', 'amount');
  return Number(value);
}

/** a × b ÷ divisor ปัดครึ่งขึ้น ใช้ BigInt เพราะผลคูณของบิลใหญ่เกินที่ number เก็บได้ตรง */
export function multiplyDivide(a: number, b: number, divisor: number): number {
  const d = BigInt(divisor);
  return toNumber((2n * BigInt(a) * BigInt(b) + d) / (2n * d));
}

export function sum(values: readonly number[]): number {
  return toNumber(values.reduce((total, value) => total + BigInt(value), 0n));
}

/**
 * แบ่ง total ตามสัดส่วน weights โดยผลรวมเท่ากับ total เสมอ
 * เศษให้ช่องที่มีเศษมากที่สุดก่อน ถ้าเท่ากันให้ช่องบนก่อน
 * เมื่อ total ไม่เกินผลรวมของ weights แต่ละช่องจะไม่ได้เกิน weight ของตัวเอง
 */
export function allocate(total: number, weights: readonly number[]): number[] {
  const weightSum = BigInt(sum(weights));
  if (weightSum === 0n) return weights.map(() => 0);

  const shares = weights.map((weight, index) => {
    const product = BigInt(total) * BigInt(weight);
    return { index, amount: product / weightSum, remainder: product % weightSum };
  });
  let left = shares.reduce((rest, share) => rest - share.amount, BigInt(total));
  const byRemainder = shares.toSorted((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
  );
  for (const share of byRemainder) {
    if (left === 0n) break;
    share.amount += 1n;
    left -= 1n;
  }
  return shares.map((share) => toNumber(share.amount));
}
