import { OFFLINE_LIMIT_DAYS } from './offline-days.ts';

/**
 * การคิดเวลาขายจริงจากนาฬิกาเครื่องที่อาจผิด (ADR A8-01)
 * ไฟล์นี้ไม่อ่านนาฬิกาเอง ชุดทดสอบจึงกำหนดเวลาได้ครบทุกกรณี
 */

const DAY_MS = 86_400_000;
/** เวลาที่ต่างกันไม่เกินเท่านี้ไม่ถือว่านาฬิกาถูกเปลี่ยน */
const TOLERANCE_MS = 30_000;
/** ไม่ได้เห็นนาฬิกานานกว่านี้ แยกไม่ออกว่าปิดร้านหรือนาฬิกาถูกเลื่อน */
const MAX_UNSEEN_MS = DAY_MS;

export type SaleClock = {
  /** บวกกับนาฬิกาเครื่องแล้วได้เวลาขายจริง */
  offsetMs: number;
  /** นาฬิกาเครื่องตอนที่ดูครั้งล่าสุด */
  seenAt: number;
  /** ตอนนั้นเวลาจริงไม่ก่อนเวลานี้ */
  knownMs: number;
  /** นาฬิกาถูกเปลี่ยนตอนที่ตามไม่ได้ ต้องถามเซิร์ฟเวอร์หรือคนขาย */
  isUnsure: boolean;
};

export type Reading = {
  /** นาฬิกาเครื่อง */
  wallMs: number;
  /** เวลาที่ตัวจับเวลาของเบราว์เซอร์เดินไปตั้งแต่ครั้งก่อน น้อยกว่าจริงได้ถ้าเครื่องหลับ */
  steadyMs: number;
  /** หน้าจอเปิดอยู่ตลอดตั้งแต่ครั้งก่อน */
  isWatched: boolean;
};

export const timeOf = ({ offsetMs }: SaleClock, wallMs: number): number => wallMs + offsetMs;

/** ดูนาฬิกาอีกครั้ง แล้วชดเชยหรือบอกว่าไม่แน่ใจถ้านาฬิกากระโดด */
export function advance(clock: SaleClock, { wallMs, steadyMs, isWatched }: Reading): SaleClock {
  const earliest = clock.knownMs + Math.max(0, steadyMs);
  const time = timeOf(clock, wallMs);
  const jumpMs = time - earliest;
  const seen = { ...clock, seenAt: wallMs };
  if (clock.isUnsure) return { ...seen, knownMs: earliest };
  if (Math.abs(jumpMs) <= TOLERANCE_MS) return { ...seen, knownMs: Math.max(earliest, time) };
  if (jumpMs < 0) {
    // หน้าจอเปิดอยู่ตลอด เครื่องจึงไม่ได้หลับ ตัวจับเวลาบอกเวลาที่ผ่านไปได้ตรง
    if (isWatched) return { ...seen, offsetMs: earliest - wallMs, knownMs: earliest };
    return { ...seen, knownMs: earliest, isUnsure: true };
  }
  // เดินหน้าอาจเป็นเพราะเครื่องหลับ ซึ่งปกติหน้าจอปิดก่อน
  if (isWatched || jumpMs > MAX_UNSEEN_MS) return { ...seen, knownMs: earliest, isUnsure: true };
  return { ...seen, knownMs: time };
}

/**
 * เวลาเซิร์ฟเวอร์ตอนตอบอยู่ระหว่างส่งคำขอกับได้คำตอบ เวลาตอนนี้จึงช้ากว่านั้นได้ไม่เกิน `waitMs`
 * ถ้าส่วนต่างเดิมยังอยู่ในช่วงนี้ใช้ค่าเดิม คำตอบที่มาช้าจึงไม่ทำให้เวลาแย่ลง
 */
export function anchor(
  clock: SaleClock | null,
  { serverMs, waitMs, wallMs }: { serverMs: number; waitMs: number; wallMs: number },
): SaleClock {
  const current = clock ? timeOf(clock, wallMs) : serverMs;
  const time = Math.min(Math.max(current, serverMs), serverMs + waitMs);
  return { offsetMs: time - wallMs, seenAt: wallMs, knownMs: time, isUnsure: false };
}

/** ช่วงที่คนขายใส่เองได้ เกินกว่านี้ต้องต่อเน็ต */
export const enterable = ({ knownMs }: SaleClock) => ({
  minMs: knownMs,
  maxMs: knownMs + OFFLINE_LIMIT_DAYS * DAY_MS,
});

/** เวลาที่ให้คนขายดูว่าใช่ไหม `null` คือเดาไม่ได้ ต้องให้ใส่เอง */
export function suggestedTime(clock: SaleClock, wallMs: number): number | null {
  const time = timeOf(clock, wallMs);
  const { minMs, maxMs } = enterable(clock);
  return time >= minMs && time <= maxMs ? time : null;
}

/** คนขายยืนยันเวลา `null` คืออยู่นอกช่วงที่เป็นไปได้ */
export function confirm(clock: SaleClock, timeMs: number, wallMs: number): SaleClock | null {
  const { minMs, maxMs } = enterable(clock);
  // ช่องเวลาไม่มีวินาที นาทีเดียวกับเวลาล่าสุดที่รู้จึงยังใช้ได้
  const time = timeMs < minMs && timeMs > minMs - 60_000 ? minMs : timeMs;
  if (time < minMs || time > maxMs) return null;
  return { offsetMs: time - wallMs, seenAt: wallMs, knownMs: time, isUnsure: false };
}
