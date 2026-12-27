import { describe, expect, it } from 'vitest';
import { offlineMs, offlineState, serverMs } from './offline-days.ts';

const DAY_MS = 86_400_000;
const start = Date.UTC(2026, 11, 1);
const after = (days: number) =>
  offlineState({ offlineMs: 0, seenAt: start }, start + days * DAY_MS);

describe('นับวันที่ไม่ได้ต่อเน็ต', () => {
  it.each([
    [0, 'ok', 48],
    [0.99, 'ok', 25],
    [1, 'warning', 24],
    [1.5, 'warning', 12],
    [1.99, 'warning', 1],
    [2, 'blocked', 0],
    [40, 'blocked', 0],
  ])('%s วันได้ %s', (days, level, hoursLeft) => {
    expect(after(days)).toEqual({ level, days: Math.floor(days), hoursLeft });
  });

  it('หมุนนาฬิกาย้อนทุกวันแล้วเวลายังสะสม', () => {
    let record = { offlineMs: 0, seenAt: start };
    for (let day = 0; day < 2; day += 1) {
      const evening = start + DAY_MS;
      record = { offlineMs: offlineMs(record, evening), seenAt: evening };
      record = { offlineMs: offlineMs(record, start), seenAt: start };
    }
    expect(offlineState(record, start).level).toBe('blocked');
  });

  it('นาฬิกาที่เร็วไป 20 วันถูกแก้ให้ตรงแล้ว ยังล็อกเมื่อครบ 2 วันจริง', () => {
    const seen = { offlineMs: 0, seenAt: start + 20 * DAY_MS };
    const fixed = { offlineMs: offlineMs(seen, start), seenAt: start };
    expect(offlineState(fixed, start + DAY_MS).level).toBe('warning');
    expect(offlineState(fixed, start + 2 * DAY_MS).level).toBe('blocked');
  });
});

describe('เวลาเซิร์ฟเวอร์ที่เครื่องนับต่อเอง', () => {
  it('ใช้เวลาที่ผ่านไป ไม่ใช่นาฬิกาเครื่องที่ตั้งผิด', () => {
    const record = { serverMs: start, seenAt: start + 40 * DAY_MS };
    expect(serverMs(record, record.seenAt + 3 * DAY_MS)).toBe(start + 3 * DAY_MS);
  });

  it('หมุนนาฬิกาย้อนแล้วเวลาไม่ถอย', () => {
    expect(serverMs({ serverMs: start, seenAt: start }, start - 5 * DAY_MS)).toBe(start);
  });

  it('ยังไม่เคยได้เวลาจากเซิร์ฟเวอร์ คือไม่รู้', () => {
    expect(serverMs({ seenAt: start }, start)).toBeUndefined();
  });
});
