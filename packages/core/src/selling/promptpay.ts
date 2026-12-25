import { MoneyError } from '../receipt-tax/index.ts';

/** ยอดที่ยาวกว่านี้ใส่ช่อง 54 ของ QR ไม่ได้ (13 ตัวรวมจุดทศนิยม) */
export const MAX_PROMPTPAY_SATANG = 999_999_999_999;

/** ช่องหนึ่งช่องคือ รหัสช่อง 2 หลัก ความยาว 2 หลัก แล้วจึงข้อมูล */
const field = (id: string, value: string) =>
  `${id}${String(value.length).padStart(2, '0')}${value}`;

/** CRC-16/CCITT-FALSE ที่แอปธนาคารใช้ตรวจว่าอ่าน QR ได้ครบ */
function checksum(text: string): string {
  let crc = 0xffff;
  for (const char of text) {
    crc ^= char.charCodeAt(0) << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * ข้อความใน QR พร้อมเพย์ที่ระบุยอด ตามมาตรฐาน EMVCo แบบร้านแสดง
 * `id` คือเบอร์มือถือ 10 หลักหรือเลข 13 หลัก ที่ผ่าน `promptpayIdSchema` แล้ว
 */
export function promptpayPayload(id: string, amountSatang: number): string {
  if (!/^(?:0[0-9]{9}|[0-9]{13})$/.test(id)) throw new RangeError('เลขพร้อมเพย์ไม่ถูกต้อง');
  if (
    !Number.isSafeInteger(amountSatang) ||
    amountSatang <= 0 ||
    amountSatang > MAX_PROMPTPAY_SATANG
  ) {
    throw new MoneyError('invalid_amount', 'amountSatang');
  }
  const receiver = id.length === 10 ? field('01', `0066${id.slice(1)}`) : field('02', id);
  const baht = Math.floor(amountSatang / 100);
  const satang = String(amountSatang % 100).padStart(2, '0');
  const body = [
    field('00', '01'),
    // 12 คือ QR ที่ใช้กับยอดนี้ครั้งเดียว
    field('01', '12'),
    field('29', field('00', 'A000000677010111') + receiver),
    field('58', 'TH'),
    field('53', '764'),
    field('54', `${baht}.${satang}`),
    // CRC คิดรวมรหัสและความยาวของช่องตัวเอง
    '6304',
  ].join('');
  return body + checksum(body);
}
