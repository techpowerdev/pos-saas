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

function calendarDate(at: Date, timeZone: string): string {
  if (Number.isNaN(at.getTime())) throw new MoneyError('invalid_date', 'soldAt');
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-US', {
      calendar: 'gregory',
      numberingSystem: 'latn',
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    throw new MoneyError('invalid_time_zone', 'timeZone');
  }
  const parts = format.formatToParts(at);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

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

/** วันเริ่มใช้ตรงกันคือการแก้ที่กรอกผิด จึงใช้แถวที่บันทึกล่าสุด */
function isVatRegistered(profiles: readonly TaxProfile[], date: string): boolean {
  if (profiles.length === 0) throw new MoneyError('tax_profile_missing', 'taxProfiles');
  const candidates = latest(profiles, date, 'taxProfiles');
  const times = candidates.map((profile) => Date.parse(profile.createdAt));
  if (times.some(Number.isNaN)) throw new MoneyError('invalid_date', 'taxProfiles.createdAt');
  const newest = candidates.filter((_, index) => times[index] === Math.max(...times));
  const registered = newest.some((profile) => profile.vatRegistered);
  if (registered && !newest.every((profile) => profile.vatRegistered)) {
    throw new MoneyError('tax_profile_conflict', 'taxProfiles');
  }
  return registered;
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
  if (!isVatRegistered(input.taxProfiles, date)) return null;
  const [rate] = latest(input.vatRates, date, 'vatRates');
  if (!rate) throw new MoneyError('vat_rate_missing', 'vatRates');
  assertRate(rate.rateBp, 'vatRates');
  return rate.rateBp;
}
