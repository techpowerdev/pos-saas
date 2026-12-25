import { calendarDate } from './calendar-date.ts';
import { assertRate } from './integer.ts';
import { MoneyError } from './money-error.ts';

/** วันเริ่มใช้เป็น ค.ศ. แบบ YYYY-MM-DD */
export type TaxProfile = {
  effectiveFrom: string;
  vatRegistered: boolean;
  /** เวลาที่บันทึกแถว แบบ ISO 8601 */
  createdAt: string;
};
export type VatRate = { effectiveFrom: string; rateBp: number };

/** ปีตั้งแต่ 2400 คือ พ.ศ. ที่ใส่ผิด ถ้าปล่อยผ่านจะกลายเป็นวันในอนาคตและไม่มี VAT */
function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value >= '2400') return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/** แถวที่มีวันเริ่มใช้ล่าสุดและไม่เกินวันที่ขาย ได้หลายแถวเมื่อวันเริ่มใช้ตรงกัน */
function latest<T extends { effectiveFrom: string }>(
  rows: readonly T[],
  date: string,
  name: string,
): T[] {
  let found: T[] = [];
  for (const [index, row] of rows.entries()) {
    if (!isCalendarDate(row.effectiveFrom)) {
      throw new MoneyError('invalid_date', `${name}.${index}.effectiveFrom`);
    }
    if (row.effectiveFrom > date) continue;
    const current = found[0]?.effectiveFrom ?? '';
    if (row.effectiveFrom > current) found = [row];
    else if (row.effectiveFrom === current) found.push(row);
  }
  return found;
}

/** วันเริ่มใช้ตรงกันคือการแก้ที่กรอกผิด จึงใช้แถวที่บันทึกล่าสุด `undefined` คือยังไม่ถึงวันเริ่มใช้ของแถวใด */
function currentProfile<T extends TaxProfile>(profiles: readonly T[], date: string): T | undefined {
  if (profiles.length === 0) throw new MoneyError('tax_profile_missing', 'taxProfiles');
  const candidates = latest(profiles, date, 'taxProfiles');
  const times = candidates.map((profile) => Date.parse(profile.createdAt));
  if (times.some(Number.isNaN)) throw new MoneyError('invalid_date', 'taxProfiles.createdAt');
  const newest = candidates.filter((_, index) => times[index] === Math.max(...times));
  const [profile] = newest;
  if (newest.some(({ vatRegistered }) => vatRegistered !== profile?.vatRegistered)) {
    throw new MoneyError('tax_profile_conflict', 'taxProfiles');
  }
  return profile;
}

/** ข้อมูลผู้เสียภาษีของวันที่ขาย เลือกด้วยกฎเดียวกับ `findVatRate` เอกสารกับอัตราจึงตรงกันเสมอ */
export function findTaxProfile<T extends TaxProfile>(input: {
  soldAt: Date;
  timeZone: string;
  taxProfiles: readonly T[];
}): T {
  const date = calendarDate(input.soldAt, input.timeZone);
  const profile = currentProfile(input.taxProfiles, date);
  if (!profile) throw new MoneyError('tax_profile_missing', 'taxProfiles');
  return profile;
}

/**
 * อัตรา VAT ของบิล คืน null เมื่อร้านยังไม่จด VAT ในวันนั้น
 * ใช้วันที่ตามปฏิทินของเวลาปิดบิล ไม่ใช้วันทำการที่ร้านตั้งเวลาตัดวันเอง
 */
export function findVatRate(input: {
  soldAt: Date;
  timeZone: string;
  taxProfiles: readonly TaxProfile[];
  vatRates: readonly VatRate[];
}): number | null {
  const date = calendarDate(input.soldAt, input.timeZone);
  if (!currentProfile(input.taxProfiles, date)?.vatRegistered) return null;
  const [rate] = latest(input.vatRates, date, 'vatRates');
  if (!rate) throw new MoneyError('vat_rate_missing', 'vatRates');
  assertRate(rate.rateBp, 'vatRates');
  return rate.rateBp;
}

/** ร้านจด VAT อยู่ หรือตั้งวันเริ่มจดไว้แล้ว เจ้าของจึงต้องเลือกสินค้าที่ยกเว้น VAT ได้ */
export function usesVat(input: {
  at: Date;
  timeZone: string;
  taxProfiles: readonly TaxProfile[];
}): boolean {
  const today = calendarDate(input.at, input.timeZone);
  const later = input.taxProfiles.map(({ effectiveFrom }) => effectiveFrom);
  return [today, ...later.filter((date) => date > today)].some(
    (date) => currentProfile(input.taxProfiles, date)?.vatRegistered,
  );
}
