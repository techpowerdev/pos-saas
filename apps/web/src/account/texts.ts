import type { BUSINESS_TYPES } from '@pos/core';

export const ROLE_NAMES = { owner: 'เจ้าของ', cashier: 'คนขาย' };
export const BUSINESS_TYPE_TEXTS: Record<
  (typeof BUSINESS_TYPES)[number],
  { name: string; detail: string }
> = {
  cafe: { name: 'กาแฟ / สั่งหน้าเคาน์เตอร์', detail: 'ตัวเลือกเมนู เลขคิว' },
  retail: { name: 'ค้าปลีก', detail: 'บาร์โค้ด สต๊อก ขายตามน้ำหนัก' },
  service: { name: 'บริการ', detail: 'รายการที่ไม่ตัดสต๊อก' },
  other: { name: 'ร้านแบบอื่น', detail: 'ขายเป็นชิ้น ตามน้ำหนัก หรือเป็นครั้ง' },
};
/** ชื่อประเภทร้าน ค่าที่แอปรุ่นนี้ไม่รู้จักแสดงตามที่ได้รับ */
export const businessTypeName = (type: string): string =>
  Object.hasOwn(BUSINESS_TYPE_TEXTS, type)
    ? BUSINESS_TYPE_TEXTS[type as keyof typeof BUSINESS_TYPE_TEXTS].name
    : type;

export const WRONG_PIN_TEXT = 'PIN ไม่ถูกต้อง ลองใหม่อีกครั้ง';

export const OUTDATED_BROWSER_TEXT =
  'เบราว์เซอร์ในเครื่องนี้เก่าเกินไป อาจทำให้บิลที่ยังไม่ส่งหาย กรุณาอัปเดต Chrome เป็นรุ่นล่าสุด แล้วเปิดแอปนี้ใน Chrome อีกครั้ง ถ้าอัปเดตไม่ได้ ให้ใช้เครื่องที่เป็น Android 10 ขึ้นไป';

const timeFormat = new Intl.DateTimeFormat('th-TH', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Bangkok',
});
const clockFormat = new Intl.DateTimeFormat('th-TH', {
  timeStyle: 'short',
  timeZone: 'Asia/Bangkok',
});

const entryTimeFormat = new Intl.DateTimeFormat('th-TH', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Bangkok',
});
const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Bangkok' });

/** วันและเวลาของรายการในประวัติ */
export const entryTimeText = (iso: string) => entryTimeFormat.format(new Date(iso));
/** วันที่ตามเวลาไทยแบบ 2026-12-24 ย้อนไปกี่วันก็ได้ */
export const dayText = (daysAgo = 0, now = Date.now()) =>
  dayFormat.format(now - daysAgo * 86_400_000);

export const percentText = (bp: number) => `${bp / 100}%`;

export const clockText = (iso: string) => clockFormat.format(new Date(iso));

/** ระบบบันทึกเวลาติดต่อทุก 5 นาที จึงไม่บอกละเอียดกว่านั้น */
export function lastSeenText(iso: string | null, now = Date.now()): string {
  const minutes = iso ? (now - Date.parse(iso)) / 60_000 : Number.POSITIVE_INFINITY;
  return minutes < 6 ? 'ใช้งานอยู่' : lastContactText(iso);
}

/** ใช้กับเครื่องที่เลิกใช้แล้วด้วย จึงไม่บอกว่าใช้งานอยู่ */
export const lastContactText = (iso: string | null): string =>
  iso ? `ติดต่อล่าสุด ${timeFormat.format(new Date(iso))}` : 'ยังไม่เคยติดต่อ';

export const pendingText = (count: number) =>
  count > 0 ? `แจ้งว่ามีบิลรอส่ง ${count} บิล` : 'ไม่มีบิลที่แจ้งว่ารอส่ง';
