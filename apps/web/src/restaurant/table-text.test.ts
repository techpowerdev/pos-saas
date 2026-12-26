import { expect, it } from 'vitest';
import { sittingText, statusOf } from './table-text.ts';

it('บอกเวลาที่นั่งเป็นชั่วโมงและนาที', () => {
  const opened = '2026-12-26T10:00:00.000Z';
  const after = (minutes: number) => sittingText(opened, Date.parse(opened) + minutes * 60_000);
  expect([after(0), after(59.9), after(60), after(125), after(-5)]).toEqual([
    '0 นาที',
    '59 นาที',
    '1 ชม. 0 นาที',
    '2 ชม. 5 นาที',
    '0 นาที',
  ]);
});

it('เครื่องอื่นคิดเงินขึ้นก่อนรอบที่ยังไม่สั่ง และรอบที่ยังไม่สั่งขึ้นก่อนการคิดเงินที่ค้างไว้', () => {
  const line = { id: 1 } as never;
  const bill = {} as never;
  const claim = {} as never;
  expect(statusOf(null)).toBe('free');
  expect(statusOf({ draft: [], bill: null, claim: null })).toBe('seated');
  expect(statusOf({ draft: [], bill, claim: null })).toBe('paying');
  expect(statusOf({ draft: [line], bill, claim: null })).toBe('unsent');
  expect(statusOf({ draft: [line], bill, claim })).toBe('claimed');
});
