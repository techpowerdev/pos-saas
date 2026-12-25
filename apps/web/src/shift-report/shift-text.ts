import { cashDifference, type ShiftSummary } from '@pos/core';
import { formatBaht } from '../platform/index.ts';
import { timeRangeText, timeText } from '../sync/index.ts';
import { SHIFT_REASON_NAMES } from './cash-lines.tsx';

type Closing = ShiftSummary['closing'];

const differenceText = (satang: number) => {
  if (satang === 0) return 'ครบพอดี';
  return satang < 0 ? `ขาด ${formatBaht(-satang)}` : `เกิน ${formatBaht(satang)}`;
};

export function resultText(closing: Closing): { text: string; tone: 'bad' | 'quiet' | undefined } {
  if (!closing) return { text: 'ยังไม่ปิด', tone: 'quiet' };
  const satang = cashDifference(closing);
  return { text: differenceText(satang), tone: satang < 0 ? 'bad' : undefined };
}

/** `null` เมื่อนับครั้งเดียว ผลครั้งแรกจึงเป็นผลที่ปิดกะ */
export const countedText = (closing: Closing): string | null =>
  closing && closing.countTimes > 1
    ? `นับ ${closing.countTimes.toLocaleString('en')} ครั้ง ครั้งแรก${differenceText(closing.firstDifferenceSatang)}`
    : null;

/** แอปรุ่นเก่าอาจเจอสาเหตุใหม่ */
export function reasonText(closing: Closing): string | null {
  if (!closing?.reason) return null;
  const { reason } = closing;
  return (Object.hasOwn(SHIFT_REASON_NAMES, reason) && SHIFT_REASON_NAMES[reason]) || 'สาเหตุอื่น';
}

export const shiftTimeText = (
  { openedAt, closing }: Pick<ShiftSummary, 'openedAt' | 'closing'>,
  readAt: string,
): string =>
  closing
    ? timeRangeText(openedAt, closing.closedAt, readAt)
    : `${timeText(openedAt, readAt)} ถึงตอนนี้`;
