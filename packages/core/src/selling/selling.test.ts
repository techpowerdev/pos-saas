import { describe, expect, it } from 'vitest';
import { businessDate, formatQueueNo, usesQueue } from './index.ts';

describe('วันที่ขาย', () => {
  const dateAt = (at: string, dayCutover: string, timeZone = 'Asia/Bangkok') =>
    businessDate({ at: new Date(at), timeZone, dayCutover });

  it.each([
    ['ก่อนเที่ยงคืน', '2026-12-24T23:59:59.999+07:00', '00:00:00', '2026-12-24'],
    ['เที่ยงคืนพอดี', '2026-12-25T00:00:00+07:00', '00:00:00', '2026-12-25'],
    ['ก่อนเวลาตัดวัน ยังเป็นวันก่อน', '2026-12-25T03:59:59.999+07:00', '04:00:00', '2026-12-24'],
    ['ถึงเวลาตัดวันพอดี', '2026-12-25T04:00:00+07:00', '04:00:00', '2026-12-25'],
    ['เวลาตัดวันมีนาที', '2026-12-25T02:29:00+07:00', '02:30', '2026-12-24'],
    ['ข้ามปี', '2027-01-01T01:00:00+07:00', '04:00:00', '2026-12-31'],
  ])('%s', (_name, at, dayCutover, expected) => {
    expect(dateAt(at, dayCutover)).toBe(expected);
  });

  it('ใช้เขตเวลาของร้าน ไม่ใช่ของเครื่อง', () => {
    const at = '2026-12-24T18:00:00Z';
    expect(dateAt(at, '00:00:00')).toBe('2026-12-25');
    expect(dateAt(at, '00:00:00', 'UTC')).toBe('2026-12-24');
  });
});

describe('เลขคิว', () => {
  it.each([
    ['01', 15, '15'],
    ['02', 15, '2-15'],
    ['12', 1, '12-1'],
  ])('จุดคิดเงิน %s เลขที่ %i ได้ %s', (code, number, expected) => {
    expect(formatQueueNo(code, number)).toBe(expected);
  });

  it('ร้านกาแฟใช้คิว ร้านอื่นไม่ใช้ จนกว่าจะตั้งเอง', () => {
    expect(usesQueue({ businessType: 'cafe', modules: {} })).toBe(true);
    expect(usesQueue({ businessType: 'retail', modules: {} })).toBe(false);
    expect(usesQueue({ businessType: 'cafe', modules: { queue: false } })).toBe(false);
    expect(usesQueue({ businessType: 'retail', modules: { queue: true } })).toBe(true);
  });
});
