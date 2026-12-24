/** รุ่นก่อนหน้านี้อาจลบฐานข้อมูลในเครื่องเองหลังถูกบังคับปิด (spec A3) */
export const MINIMUM_CHROMIUM = 159;

/**
 * เบราว์เซอร์นี้เก็บบิลได้โดยไม่ลบเองหรือไม่
 * ดูรุ่นของ Chromium ซึ่ง Edge และ Samsung Internet บอกไว้ด้วยคำว่า Chrome เหมือนกัน
 * เบราว์เซอร์ที่ไม่ใช่ Chromium เช่น Safari ไม่มีอาการนี้
 * แต่ถ้าเป็น Chromium ที่ซ่อนรุ่นไว้ ให้ถือว่าไม่ปลอดภัย มีแต่ Chromium ที่มี `userAgentData`
 */
export function isBrowserSafe(
  userAgent = navigator.userAgent,
  hasUserAgentData = 'userAgentData' in navigator,
): boolean {
  const version = /\b(?:Headless)?Chrom(?:e|ium)\/(\d+)/.exec(userAgent)?.[1];
  if (version !== undefined) return Number(version) >= MINIMUM_CHROMIUM;
  const hidesChromium = /Android/.test(userAgent) && !/Firefox/.test(userAgent);
  return !hasUserAgentData && !hidesChromium;
}
