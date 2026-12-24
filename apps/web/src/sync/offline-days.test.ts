import { describe, expect, it } from 'vitest';
import { offlineState } from './offline-days.ts';

const DAY_MS = 86_400_000;
const start = Date.UTC(2026, 11, 1);
const after = (days: number, latest = 0) =>
  offlineState({ contactAt: start, latestAt: start + latest * DAY_MS }, start + days * DAY_MS);

describe('นับวันที่ไม่ได้ต่อเน็ต', () => {
  it.each([
    [0, 'ok', 14],
    [10.99, 'ok', 4],
    [11, 'warning', 3],
    [13.99, 'warning', 1],
    [14, 'blocked', 0],
    [40, 'blocked', 0],
  ])('%s วันได้ %s', (days, level, daysLeft) => {
    expect(after(days)).toEqual({ level, days: Math.floor(days), daysLeft });
  });

  it('หมุนนาฬิกาย้อนแล้วยังนับจากเวลาล่าสุดที่เคยเห็น', () => {
    expect(after(1, 14).level).toBe('blocked');
    expect(after(-5, 0)).toEqual({ level: 'ok', days: 0, daysLeft: 14 });
  });

  it('ยังไม่มีบันทึกถือว่าเพิ่งจับคู่', () => {
    expect(offlineState(undefined, start).level).toBe('ok');
  });
});
