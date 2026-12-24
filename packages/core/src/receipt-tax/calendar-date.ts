import { MoneyError } from './money-error.ts';

/** วันตามปฏิทินของเขตเวลานั้น แบบ YYYY-MM-DD ปี ค.ศ. */
export function calendarDate(at: Date, timeZone: string): string {
  if (Number.isNaN(at.getTime())) throw new MoneyError('invalid_date', 'at');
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
