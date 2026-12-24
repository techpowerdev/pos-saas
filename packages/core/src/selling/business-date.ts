import { calendarDate } from '../receipt-tax/index.ts';

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

/**
 * วันที่ขายแบบ YYYY-MM-DD ก่อนถึงเวลาตัดวันยังนับเป็นวันก่อน
 * ใช้กับคิวและรายงาน ส่วนอัตรา VAT ใช้วันตามปฏิทิน
 */
export function businessDate(input: {
  at: Date;
  timeZone: string;
  /** แบบ HH:MM หรือ HH:MM:SS */
  dayCutover: string;
}): string {
  const [hours = 0, minutes = 0] = input.dayCutover.split(':').map(Number);
  const cutoverMs = hours * HOUR_MS + minutes * MINUTE_MS;
  return calendarDate(new Date(input.at.getTime() - cutoverMs), input.timeZone);
}
