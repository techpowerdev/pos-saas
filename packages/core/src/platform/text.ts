import { z } from 'zod';

/** ข้อความบรรทัดเดียว ไม่รับอักขระควบคุมและครึ่งตัวของอีโมจิ เพราะฐานข้อมูลเก็บบางตัวไม่ได้และใบเสร็จพิมพ์ไม่ได้ */
export const textLine = (max: number, empty: string, tooLong: string) =>
  z
    .string()
    .trim()
    .min(1, empty)
    .max(max, tooLong)
    .regex(/^[^\p{Cc}\p{Cs}]*$/u, 'มีอักขระที่ใช้ไม่ได้');
