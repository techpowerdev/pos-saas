import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/** token สุ่ม 256 บิต ฐานข้อมูลเก็บเฉพาะลายนิ้วมือ */
export function createToken(): { token: string; hash: Buffer } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest();

export const randomDigits = (length: number) =>
  Array.from({ length }, () => randomInt(10)).join('');

export type Keyed = (purpose: string, ...parts: string[]) => Buffer;

/** รหัสสั้นและเบอร์โทรไล่หาจาก hash ธรรมดาได้ จึงผสมกุญแจที่ไม่อยู่ในฐานข้อมูล */
export const createKeyed =
  (secret: string): Keyed =>
  (purpose, ...parts) =>
    createHmac('sha256', secret)
      .update(JSON.stringify([purpose, ...parts]))
      .digest();

export const sameBytes = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);
