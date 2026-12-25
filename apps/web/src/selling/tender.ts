import type { KeypadKey } from '../platform/index.ts';

/** ยอดที่กำลังใส่ ยังไม่นับว่ารับ `source` บอกว่ากดครั้งถัดไปต่อท้าย บวกเพิ่ม หรือเริ่มใหม่ */
export type Tender = { satang: number; source: 'none' | 'exact' | 'quick' | 'typed' };

export const NO_TENDER: Tender = { satang: 0, source: 'none' };

/** ธนบัตรที่กดเพิ่มทีละใบ หน่วยเป็นบาท */
export const CASH_BAHT = [20, 50, 100, 500, 1000] as const;

/** ไม่เกิน 999,999 บาท ยกเว้นกดพอดีบิลที่ยอดสูงกว่านั้น */
const MAX_BAHT = 999_999;

export const exactTender = (satang: number): Tender => ({ satang, source: 'exact' });

/** กด 100 สองครั้งคือ 200 */
export function addCash(tender: Tender, baht: number): Tender {
  const before = tender.source === 'exact' ? 0 : tender.satang;
  const satang = before + baht * 100;
  return satang > MAX_BAHT * 100 ? tender : { satang, source: 'quick' };
}

/** แป้นตัวเลขใส่เป็นบาทเต็ม */
export function typeBaht(tender: Tender, key: KeypadKey): Tender {
  const digits = tender.source === 'typed' ? String(tender.satang / 100) : '';
  const next = Number(key === 'backspace' ? digits.slice(0, -1) : digits + key);
  return next > MAX_BAHT ? tender : { satang: next * 100, source: 'typed' };
}
