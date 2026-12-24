import { assertInteger } from './integer.ts';
import { MoneyError } from './money-error.ts';

/** วันที่ทุกช่องเป็น ค.ศ. แบบ YYYY-MM-DD */
export type TaxProfile = { effectiveFrom: string; vatRegistered: boolean };
export type VatRate = { effectiveFrom: string; rateBp: number };

function calendarDate(at: Date, timeZone: string): string {
  if (Number.isNaN(at.getTime())) throw new MoneyError('invalid_date', 'soldAt');
  const parts = new Intl.DateTimeFormat('en-US', {
    calendar: 'gregory',
    numberingSystem: 'latn',
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function latest<T extends { effectiveFrom: string }>(
  rows: readonly T[],
  date: string,
  name: string,
) {
  let found: T | undefined;
  for (const [index, row] of rows.entries()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.effectiveFrom)) {
      throw new MoneyError('invalid_date', `${name}.${index}.effectiveFrom`);
    }
    if (row.effectiveFrom <= date && (!found || row.effectiveFrom > found.effectiveFrom)) {
      found = row;
    }
  }
  return found;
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
  if (!latest(input.taxProfiles, date, 'taxProfiles')?.vatRegistered) return null;
  const rate = latest(input.vatRates, date, 'vatRates');
  if (!rate) throw new MoneyError('vat_rate_missing', 'vatRates');
  assertInteger(rate.rateBp, 0, 'invalid_rate', 'vatRates');
  return rate.rateBp;
}
