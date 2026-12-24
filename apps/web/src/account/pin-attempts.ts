/** จำนวนครั้งที่ใส่ PIN ผิดติดกันในเครื่อง เก็บถาวรเพื่อให้ปิดแอปแล้วยังพักอยู่ */
export type PinAttempts = { wrong: number; pausedUntil: number };

const wrongBeforePause = 5;
const pauseMs = 60_000;

export const noAttempts: PinAttempts = { wrong: 0, pausedUntil: 0 };

/** นับว่าผิดไว้ก่อนตรวจ ปิดแอประหว่างตรวจจึงไม่ได้ลองฟรี */
export function countAttempt({ wrong }: PinAttempts, now: number): PinAttempts {
  const next = wrong + 1;
  return { wrong: next, pausedUntil: next % wrongBeforePause === 0 ? now + pauseMs : 0 };
}

/** เหลือเวลาพักกี่วินาที ถ้านาฬิกาเครื่องถูกตั้งถอยหลังก็ไม่พักนานเกินหนึ่งนาที */
export function pauseSeconds({ pausedUntil }: PinAttempts, now: number): number {
  return Math.ceil(Math.min(Math.max(pausedUntil - now, 0), pauseMs) / 1000);
}

export function readPinAttempts(value: unknown): PinAttempts {
  const { wrong, pausedUntil } = (value ?? {}) as Partial<PinAttempts>;
  return Number.isInteger(wrong) && Number.isFinite(pausedUntil)
    ? (value as PinAttempts)
    : noAttempts;
}
