const FIRST_RETRY_MS = 2000;
const LONGEST_RETRY_MS = 5 * 60_000;

/** รอ 2, 4, 8 วินาที จนถึง 5 นาที บวกเวลาสุ่มไม่เกินครึ่ง ทุกร้านจึงไม่ส่งพร้อมกันเมื่อเซิร์ฟเวอร์กลับมา */
export function retryDelayMs(
  failures: number,
  random: number,
  longestMs = LONGEST_RETRY_MS,
): number {
  const base = Math.min(FIRST_RETRY_MS * 2 ** (failures - 1), longestMs);
  return Math.round(base * (1 + random / 2));
}
