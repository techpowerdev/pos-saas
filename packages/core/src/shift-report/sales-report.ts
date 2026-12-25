import { multiplyDivide, vatInGross } from '../receipt-tax/index.ts';

/** ยอดรวมของบิลที่มีวันที่ขายและอัตรา VAT เดียวกัน */
export type SalesGroup = {
  vatRateBp: number | null;
  totalSatang: number;
  vatSatang: number;
  /** ผลรวมของต้นทุนต่อหน่วย × จำนวนหน่วยพัน ยังไม่ปัดเศษ */
  costMilliSatang: number;
  /** จำนวนรายการที่มีต้นทุน */
  costedLineCount: number;
  /** ยอดของรายการที่ไม่มีต้นทุน แยกตาม VAT ของสินค้า */
  uncostedVatableSatang: number;
  uncostedExemptSatang: number;
};

/**
 * กำไรขั้นต้นของหนึ่งวัน = ยอดขาย − VAT − ต้นทุน นับเฉพาะรายการที่มีต้นทุน (spec E1)
 * `null` คือไม่มีรายการไหนมีต้นทุน จึงบอกกำไรไม่ได้
 */
export function dayGrossProfit(groups: readonly SalesGroup[]): number | null {
  if (groups.every((group) => group.costedLineCount === 0)) return null;
  const revenueSatang = groups.reduce((total, group) => {
    const { vatRateBp, totalSatang, vatSatang, uncostedVatableSatang, uncostedExemptSatang } =
      group;
    const uncostedSatang =
      uncostedVatableSatang + uncostedExemptSatang - vatInGross(uncostedVatableSatang, vatRateBp);
    return total + totalSatang - vatSatang - uncostedSatang;
  }, 0);
  const costMilliSatang = groups.reduce((total, group) => total + group.costMilliSatang, 0);
  return revenueSatang - multiplyDivide(costMilliSatang, 1, 1000);
}

/** ผลรวมของกำไรรายวัน วันที่บอกไม่ได้ไม่ถูกนับ */
export function sumGrossProfit(days: readonly (number | null)[]): number | null {
  const known = days.filter((day) => day !== null);
  return known.length === 0 ? null : known.reduce((total, day) => total + day, 0);
}

/** ปัดครึ่งขึ้นเป็นสตางค์ `null` คือไม่มีบิล */
export const averageBill = (totalSatang: number, billCount: number): number | null =>
  billCount === 0 ? null : multiplyDivide(totalSatang, 1, billCount);

export type HourSales = { hour: number; totalSatang: number };

/**
 * เรียงชั่วโมงตามลำดับของวันที่ขาย และเติมชั่วโมงที่ไม่มีบิลระหว่างชั่วโมงแรกกับสุดท้าย
 * ร้านที่ตัดวันตอนตี 4 ชั่วโมงหลังเที่ยงคืนจึงอยู่ท้ายสุด
 */
export function fillHours(hours: readonly HourSales[], cutoverHour: number): HourSales[] {
  const totals = new Map(hours.map(({ hour, totalSatang }) => [hour, totalSatang]));
  const ordered = Array.from({ length: 24 }, (_, index) => (cutoverHour + index) % 24);
  const first = ordered.findIndex((hour) => totals.has(hour));
  const last = ordered.findLastIndex((hour) => totals.has(hour));
  if (first < 0) return [];
  return ordered
    .slice(first, last + 1)
    .map((hour) => ({ hour, totalSatang: totals.get(hour) ?? 0 }));
}
