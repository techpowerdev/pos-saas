import { z } from 'zod';

export type StaffRole = 'owner' | 'cashier';

export const PIN_LENGTHS: Record<StaffRole, number> = { owner: 6, cashier: 4 };

/** เลขซ้ำทั้งหมดหรือเลขเรียงเป็นเลขที่คนเดาก่อน */
const isGuessable = (pin: string) =>
  new Set(pin).size === 1 || '01234567890'.includes(pin) || '09876543210'.includes(pin);

export const pinSchema = (role: StaffRole) =>
  z
    .string()
    .regex(new RegExp(`^[0-9]{${PIN_LENGTHS[role]}}$`), `ใส่ตัวเลข ${PIN_LENGTHS[role]} หลัก`)
    .refine((pin) => !isGuessable(pin), 'เลขซ้ำหรือเลขเรียงเดาง่ายเกินไป');

type KeyHandle = { readonly type: string };
/** ส่วนของ Web Crypto ที่มีเหมือนกันทั้งในเบราว์เซอร์และ Node.js */
declare const crypto: {
  getRandomValues(bytes: Uint8Array): Uint8Array;
  subtle: {
    importKey(
      format: 'raw',
      key: Uint8Array,
      algorithm: 'PBKDF2',
      extractable: false,
      usages: ['deriveBits'],
    ): Promise<KeyHandle>;
    deriveBits(
      algorithm: { name: 'PBKDF2'; hash: 'SHA-256'; salt: Uint8Array; iterations: number },
      key: KeyHandle,
      bits: number,
    ): Promise<ArrayBuffer>;
  };
};

const HASH_SCHEME = 'pbkdf2-sha256';
const DEFAULT_ITERATIONS = 600_000;

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const fromHex = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

async function derive(pin: string, salt: Uint8Array, iterations: number): Promise<string> {
  const secret = Uint8Array.from(pin, (digit) => digit.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', secret, 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    256,
  );
  return toHex(new Uint8Array(bits));
}

/** เก็บจำนวนรอบไว้ในข้อความ จึงเพิ่มรอบทีหลังได้โดย PIN เดิมยังใช้ได้ */
export async function hashPin(pin: string, iterations = DEFAULT_ITERATIONS): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return [HASH_SCHEME, iterations, toHex(salt), await derive(pin, salt, iterations)].join('$');
}

/** ใช้ทั้งในเครื่องตอนไม่มีเน็ตและบนเซิร์ฟเวอร์ ค่าที่อ่านไม่ออกถือว่าไม่ตรง */
export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  const match = /^pbkdf2-sha256\$([1-9][0-9]{0,7})\$([0-9a-f]{32})\$([0-9a-f]{64})$/.exec(stored);
  if (!match?.[1] || !match[2] || !match[3]) return false;
  const actual = await derive(pin, fromHex(match[2]), Number(match[1]));
  let difference = 0;
  for (let index = 0; index < actual.length; index += 1) {
    difference |= actual.charCodeAt(index) ^ match[3].charCodeAt(index);
  }
  return difference === 0;
}
