import { z } from 'zod';

/** อักขระควบคุม ครึ่งตัวของอีโมจิ และตัวกลับทิศข้อความ ฐานข้อมูลเก็บบางตัวไม่ได้ และทำให้ใบเสร็จอ่านผิด */
const FORBIDDEN = /[\p{Cc}\p{Cs}\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;

/** ข้อความบรรทัดเดียวที่ต้องมีตัวที่มองเห็นอย่างน้อยหนึ่งตัว */
export const textLine = (max: number, empty: string, tooLong: string) =>
  z
    .string()
    .trim()
    .max(max, tooLong)
    .refine((text) => VISIBLE.test(text), empty)
    .refine((text) => !FORBIDDEN.test(text), 'มีอักขระที่ใช้ไม่ได้');
