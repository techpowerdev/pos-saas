import { cashDifference, type ShiftSummary } from '@pos/core';
import { formatBaht } from '../platform/index.ts';
import { timeRangeText, timeText } from '../sync/index.ts';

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

export const shiftTimeText = (
  { openedAt, closing }: Pick<ShiftSummary, 'openedAt' | 'closing'>,
  readAt: string,
): string =>
  closing
    ? timeRangeText(openedAt, closing.closedAt, readAt)
    : `${timeText(openedAt, readAt)} ถึงตอนนี้`;
