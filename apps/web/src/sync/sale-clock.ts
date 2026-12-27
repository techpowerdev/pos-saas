import type { DeviceDatabase } from './database.ts';
import {
  advance,
  anchor,
  confirm,
  enterable,
  type SaleClock,
  suggestedTime,
  timeOf,
} from './sale-time.ts';

/**
 * เวลาขายจริงของแท็บนี้ ใช้แทนนาฬิกาเครื่องทุกที่ที่เวลาลงในบิล กะ หรืองานที่ส่ง (ADR A8-01)
 * ชุดทดสอบ image เรียกผ่านไฟล์อื่น จึงใช้ของเบราว์เซอร์เฉพาะใน `loadSaleClock`
 */

/** สั้นพอที่การเปลี่ยนนาฬิกาขณะหน้าจอเปิดถูกจับได้ก่อนปิดบิลถัดไป */
const TICK_MS = 10_000;
const SAVE_INTERVAL_MS = 60_000;

/** `null` คือยังไม่เคยรู้เวลาเซิร์ฟเวอร์ ใช้นาฬิกาเครื่องไปก่อน */
let clock: SaleClock | null = null;
let steadyAt = 0;
/** หน้าจอปิดไปตั้งแต่ดูนาฬิกาครั้งก่อน */
let wasHidden = false;
let home: DeviceDatabase | null = null;
let savedAt = Number.NEGATIVE_INFINITY;
let isWatching = false;
let channel: BroadcastChannel | null = null;
const listeners = new Set<() => void>();

const isHidden = () => globalThis.document?.visibilityState === 'hidden';

function set(next: SaleClock, steady: number): void {
  const isChanged = clock?.isUnsure !== next.isUnsure || clock.offsetMs !== next.offsetMs;
  clock = next;
  steadyAt = steady;
  wasHidden = isHidden();
  // การวาดหน้าก็ดูเวลา จึงบอกหลังวาดเสร็จ
  if (isChanged) {
    queueMicrotask(notify);
    // แท็บที่ซ่อนอยู่ไม่เห็นนาฬิกา จึงต้องบอกส่วนต่างที่แน่ใจแล้ว
    if (!next.isUnsure) channel?.postMessage({ device: home?.name, clock: next });
  }
  if (isChanged || steady - savedAt >= SAVE_INTERVAL_MS) save();
}

const notify = () => {
  for (const listener of listeners) listener();
};

/** จดไม่ได้ก็ยังขายต่อได้ แค่รู้เวลาเก่ากว่าตอนเปิดแอปครั้งหน้า */
function save(): void {
  if (!home || !clock) return;
  savedAt = performance.now();
  void home.writeState('saleClock', clock).catch(() => {});
}

function look(): number {
  const wallMs = Date.now();
  if (!clock) return wallMs;
  const steady = performance.now();
  set(
    advance(clock, { wallMs, steadyMs: steady - steadyAt, isWatched: !wasHidden && !isHidden() }),
    steady,
  );
  // ตอนไม่แน่ใจ นาฬิกาอาจกระโดดไปแล้ว เวลาล่าสุดที่รู้ผิดน้อยกว่า
  return clock.isUnsure ? clock.knownMs : timeOf(clock, wallMs);
}

/** เวลาขายจริง (มิลลิวินาที) ใช้แสดงผลและงานที่ไม่ได้กำหนดวันของยอดเงิน */
export const saleTime = (): number => look();
/** เวลาขายจริงแบบ ISO 8601 กำหนดครั้งเดียวต่อคำขอ สั่งซ้ำจึงได้เวลาเดิม */
export const saleTimeIso = (): string => new Date(look()).toISOString();

/**
 * เวลาที่จะลงในบิล กะ คืนเงิน เงินเข้า-ออก และสต๊อก
 * `null` คือต้องหยุดไว้ก่อน หน้าถามเวลากำลังขึ้น แล้วให้คนขายกดใหม่
 */
export function recordTime(): string | null {
  const time = look();
  return clock?.isUnsure ? null : new Date(time).toISOString();
}

/** เรียกก่อนส่งคำขอ แล้วส่งเวลาที่เซิร์ฟเวอร์ตอบให้ฟังก์ชันที่ได้ */
export function timeRequest(): (serverTime: unknown) => void {
  const sent = { wallMs: Date.now(), steady: performance.now() };
  return (serverTime) => {
    const serverMs = typeof serverTime === 'string' ? Date.parse(serverTime) : Number.NaN;
    if (Number.isNaN(serverMs)) return;
    look();
    const wallMs = Date.now();
    const steady = performance.now();
    // เครื่องหลับระหว่างรอทำให้ตัวจับเวลาน้อยกว่าจริง ส่วนนาฬิกาอาจถูกเปลี่ยน จึงใช้ค่าที่มากกว่า
    const waitMs = Math.max(steady - sent.steady, wallMs - sent.wallMs);
    // รอนานขนาดนี้บอกเวลาไม่ได้ คำขอถัดไปจะบอกเอง
    if (waitMs > SAVE_INTERVAL_MS) return;
    set(anchor(clock, { serverMs, waitMs, wallMs }), steady);
  };
}

/** ใช้สิ่งที่จำไว้จากครั้งก่อน และเริ่มตามดูนาฬิกา เรียกซ้ำได้ */
export async function loadSaleClock(database: DeviceDatabase): Promise<void> {
  const isSameDevice = home?.name === database.name;
  home = database;
  if (!isWatching) watch();
  if (clock) {
    if (!isSameDevice) save();
    return;
  }
  const [saved, sync] = [await database.readState('saleClock'), await database.readState('sync')];
  // อีกคำขออาจได้คำตอบจากเซิร์ฟเวอร์ระหว่างอ่าน
  if (clock) return;
  // แอปรุ่นก่อนวัดส่วนต่างไว้แล้ว แต่ยังไม่ได้ใช้กับบิล
  const before =
    saved ??
    (sync?.serverMs !== undefined
      ? {
          offsetMs: -sync.clockSkewMs,
          seenAt: sync.seenAt,
          knownMs: sync.seenAt - sync.clockSkewMs,
          isUnsure: false,
        }
      : null);
  if (!before) return;
  const reading = { wallMs: Date.now(), steadyMs: 0, isWatched: false };
  set(advance(before, reading), performance.now());
}

function watch(): void {
  isWatching = true;
  setInterval(() => {
    if (!isHidden()) look();
  }, TICK_MS);
  channel = new BroadcastChannel('pos-sale-clock');
  channel.onmessage = ({ data }: MessageEvent<{ device: string; clock: SaleClock }>) => {
    if (data.device !== home?.name) return;
    clock = data.clock;
    steadyAt = performance.now();
    // ข้อความอาจมาถึงช้าถ้าแท็บนี้ถูกพักไว้
    wasHidden = true;
    look();
    notify();
  };
  document.addEventListener('visibilitychange', () => {
    // ก่อนพักหน้าจอยังถือว่าเห็นอยู่ ส่วนตอนกลับมาเครื่องอาจเพิ่งตื่น
    look();
    if (isHidden()) save();
  });
}

export function watchSaleClock(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** ต้องถามเซิร์ฟเวอร์หรือคนขายก่อนลงเวลาในบิล */
export const isSaleTimeUnsure = (): boolean => clock?.isUnsure ?? false;

/** สิ่งที่ใช้ถามคนขาย `suggestedMs` เป็น `null` เมื่อเดาไม่ได้ */
export function readTimeQuestion() {
  look();
  if (!clock) return null;
  return { ...enterable(clock), suggestedMs: suggestedTime(clock, Date.now()) };
}

/** คนขายยืนยันเวลา `false` คืออยู่นอกช่วงที่เป็นไปได้ */
export function confirmSaleTime(timeMs: number): boolean {
  look();
  const next = clock && confirm(clock, timeMs, Date.now());
  if (!next) return false;
  set(next, performance.now());
  return true;
}
