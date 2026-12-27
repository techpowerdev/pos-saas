import { describe, expect, it } from 'vitest';
import {
  advance,
  anchor,
  confirm,
  enterable,
  type Reading,
  type SaleClock,
  suggestedTime,
  timeOf,
} from './sale-time.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const YEAR = 365 * DAY;
const REAL = Date.parse('2026-12-24T08:00:00+07:00');

/** ติดต่อเซิร์ฟเวอร์ตอนนาฬิกาเครื่องคลาดเท่านี้ */
const contacted = (skewMs: number) =>
  anchor(null, { serverMs: REAL, waitMs: 200, wallMs: REAL + skewMs });
/** เวลาจริงผ่านไปเท่าไร และนาฬิกาถูกเลื่อนระหว่างนั้นเท่าไร */
const later = (
  clock: SaleClock,
  passedMs: number,
  { jumpMs = 0, ...reading }: { jumpMs?: number } & Partial<Reading> = {},
) => {
  const wallMs = clock.seenAt + passedMs + jumpMs;
  const next = advance(clock, { steadyMs: passedMs, isWatched: true, ...reading, wallMs });
  return { clock: next, time: timeOf(next, wallMs), wallMs };
};

describe.each([
  ['เร็ว 1 ปี', YEAR],
  ['ช้า 1 ปี', -YEAR],
  ['ตรง', 0],
])('นาฬิกา%s', (_name, skewMs) => {
  it('ได้เวลาจริงทันที และหลังปิดแอป 14 ชั่วโมงโดยไม่มีเน็ต', () => {
    const clock = contacted(skewMs);
    expect(timeOf(clock, REAL + skewMs)).toBe(REAL);
    const next = later(clock, 14 * HOUR, { steadyMs: 0, isWatched: false });
    expect(next.time).toBe(REAL + 14 * HOUR);
    expect(next.clock.isUnsure).toBe(false);
  });

  it('ถอยหลังขณะหน้าจอเปิด เวลาเดินต่อเนื่อง', () => {
    for (const jumpMs of [-5 * MINUTE, -3 * HOUR, -YEAR]) {
      const next = later(contacted(skewMs), 10_000, { jumpMs });
      expect(next.time).toBe(REAL + 10_000);
      expect(next.clock.isUnsure).toBe(false);
    }
  });
});

it('พักหน้าจอ 8 ชั่วโมงแล้วตัวจับเวลาหยุด เวลาไม่ช้าลงและไม่ถาม', () => {
  const next = later(contacted(0), 8 * HOUR, { steadyMs: 5000, isWatched: false });
  expect(next.time).toBe(REAL + 8 * HOUR);
  expect(next.clock.isUnsure).toBe(false);
});

it('ไม่แน่ใจเมื่อถอยหลังตอนปิดแอป ไม่ได้เปิดเกิน 24 ชั่วโมง หรือเดินหน้าขณะหน้าจอเปิด', () => {
  const closed = { steadyMs: 0, isWatched: false };
  expect(later(contacted(0), HOUR, { ...closed, jumpMs: -2 * HOUR }).clock.isUnsure).toBe(true);
  expect(later(contacted(0), 24 * HOUR, closed).clock.isUnsure).toBe(false);
  expect(later(contacted(0), 25 * HOUR, closed).clock.isUnsure).toBe(true);
  expect(later(contacted(0), 10_000, { jumpMs: 3 * HOUR }).clock.isUnsure).toBe(true);
});

it('ไม่แน่ใจแล้วยังไม่แน่ใจจนกว่าเซิร์ฟเวอร์ตอบหรือคนขายยืนยัน', () => {
  const { clock } = later(contacted(0), 10_000, { jumpMs: YEAR });
  const { clock: next, wallMs } = later(clock, MINUTE);
  expect(next).toMatchObject({ isUnsure: true, knownMs: REAL + 10_000 + MINUTE });
  const answered = anchor(next, { serverMs: REAL + 2 * MINUTE, waitMs: 100, wallMs });
  expect(answered.isUnsure).toBe(false);
  expect(Math.abs(timeOf(answered, wallMs) - REAL - 2 * MINUTE)).toBeLessThanOrEqual(100);
});

it('นาฬิกาคลาดเล็กน้อยไม่ถือว่าถูกเปลี่ยน', () => {
  for (const jumpMs of [-20_000, 20_000]) {
    expect(later(contacted(0), 10_000, { jumpMs }).clock.isUnsure).toBe(false);
  }
});

it('คำตอบที่มาช้าไม่ทำให้เวลาที่ถูกอยู่แล้วคลาด และไม่คลาดเกินเวลาที่รอ', () => {
  const slow = { serverMs: REAL, waitMs: 40_000, wallMs: REAL + 40_000 };
  expect(timeOf(anchor(contacted(0), slow), slow.wallMs)).toBe(REAL + 40_000);
  const first = timeOf(anchor(null, slow), slow.wallMs);
  expect(REAL + 40_000 - first).toBeLessThanOrEqual(40_000);
});

describe('คนขายยืนยันเวลา', () => {
  it('เสนอเวลาให้ดูเฉพาะเมื่ออยู่ในช่วงที่เป็นไปได้', () => {
    const closed = { steadyMs: 0, isWatched: false };
    const overnight = later(contacted(0), 30 * HOUR, closed);
    expect(suggestedTime(overnight.clock, overnight.wallMs)).toBe(REAL + 30 * HOUR);
    for (const jumpMs of [YEAR, -YEAR]) {
      const next = later(contacted(0), HOUR, { ...closed, jumpMs });
      expect(suggestedTime(next.clock, next.wallMs)).toBeNull();
    }
  });

  it('ใส่ได้ตั้งแต่เวลาล่าสุดที่รู้ถึง 2 วันหลังจากนั้น', () => {
    const { clock, wallMs } = later(contacted(0), HOUR, {
      ...{ steadyMs: 0, isWatched: false, jumpMs: YEAR },
    });
    expect(enterable(clock)).toEqual({ minMs: REAL, maxMs: REAL + 2 * DAY });
    expect(confirm(clock, REAL - MINUTE, wallMs)).toBeNull();
    expect(confirm(clock, REAL + 2 * DAY + 1, wallMs)).toBeNull();
    expect(confirm(clock, REAL + YEAR, wallMs)).toBeNull();
    const confirmed = confirm(clock, REAL + HOUR, wallMs);
    expect(confirmed && timeOf(confirmed, wallMs)).toBe(REAL + HOUR);
    expect(confirmed?.isUnsure).toBe(false);
  });

  it('นาทีเดียวกับเวลาล่าสุดที่รู้ใส่ได้ แม้ช่องเวลาไม่มีวินาที', () => {
    const clock = { ...contacted(0), knownMs: REAL + 45_000, isUnsure: true };
    expect(confirm(clock, REAL, REAL)?.knownMs).toBe(REAL + 45_000);
  });
});
