import type { QuarantinedItem } from '@pos/core';

const timeFormat = new Intl.DateTimeFormat('th-TH', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Bangkok',
});
export const timeText = (iso: string) => timeFormat.format(new Date(iso));

const TYPE_NAMES: Record<string, string> = {
  'order.create': 'บิล',
  'shift.open': 'เปิดกะ',
  'audit.append': 'ลบบิลที่พักไว้',
};

/** เลขใบเสร็จ หรือชื่อเรื่องถ้าไม่ใช่บิล แอปรุ่นเก่าอาจเจอชนิดงานใหม่ */
export const itemTitle = ({ type, receiptNo }: QuarantinedItem): string =>
  receiptNo ??
  (type === 'order.create'
    ? 'บิลที่อ่านเลขไม่ได้'
    : Object.hasOwn(TYPE_NAMES, type)
      ? (TYPE_NAMES[type] ?? '')
      : 'รายการอื่น');

type Reason = {
  title: string;
  explain: (item: QuarantinedItem, existingSoldAt: string | null) => string;
};

const REASONS: Record<string, Reason> = {
  device_revoked: {
    title: 'เครื่องถูกถอดแล้ว',
    explain: ({ deviceLabel }) =>
      `${deviceLabel} ส่งรายการนี้มาหลังถูกถอด ถ้าเป็นเครื่องของร้านและเกิดขึ้นจริง กดรับได้`,
  },
  wrong_time: {
    title: 'วันที่ในเครื่องผิด',
    explain: ({ occurredAt, receivedAt }) =>
      `${occurredAt ? `ในเครื่องเป็น ${timeText(occurredAt)} แต่` : ''}เซิร์ฟเวอร์ได้รับเมื่อ ${timeText(receivedAt)}`,
  },
  vat_rate_mismatch: {
    title: 'VAT ในบิลไม่ตรงกับร้าน',
    explain: () => 'บิลคิด VAT ไม่ตรงกับสถานะ VAT ของร้านในวันที่ขาย ถ้ารับ ยอด VAT จะเป็นไปตามที่พิมพ์ในใบ',
  },
  already_exists: {
    title: 'เลขใบเสร็จซ้ำ',
    explain: (_, existingSoldAt) =>
      existingSoldAt
        ? `เลขนี้มีบิลอื่นใช้แล้วเมื่อ ${timeText(existingSoldAt)} จึงรับเข้าระบบยังไม่ได้`
        : 'มีรายการอื่นใช้เลขหรือรหัสนี้แล้ว จึงรับเข้าระบบยังไม่ได้',
  },
  amount_mismatch: {
    title: 'ยอดเงินในบิลไม่ตรงกัน',
    explain: () => 'ยอดรวม ส่วนลด VAT หรือเงินที่รับ ไม่ตรงกับที่ระบบคำนวณ',
  },
  missing_reference: {
    title: 'ข้อมูลที่บิลใช้ยังไม่มีในระบบ',
    explain: () => 'เช่น กะ คนขาย หรือสินค้า ถ้ามีรายการเปิดกะรออยู่ในหน้านี้ ให้จัดการรายการนั้นก่อน',
  },
  operation_conflict: {
    title: 'ลำดับซ้ำกับรายการอื่น',
    explain: () => 'เครื่องส่งสองรายการที่ใช้ลำดับเดียวกัน กดตรวจอีกครั้งเพื่อให้ระบบรับเป็นรายการใหม่',
  },
  invalid_payload: {
    title: 'ระบบอ่านข้อมูลไม่ได้',
    explain: () => 'ข้อมูลที่เครื่องส่งมาไม่ครบหรือผิดรูปแบบ',
  },
  unknown_type: {
    title: 'ระบบยังไม่รู้จักรายการนี้',
    explain: () => 'แอปในเครื่องอาจใหม่กว่าระบบ รอระบบอัปเดตแล้วกดตรวจอีกครั้ง',
  },
  internal_error: {
    title: 'ระบบขัดข้องตอนบันทึก',
    explain: () => 'ไม่ใช่ความผิดของเครื่องขาย กดตรวจอีกครั้งในภายหลัง',
  },
};

/** สาเหตุใหม่ที่แอปรุ่นนี้ยังไม่รู้จัก */
const UNKNOWN_REASON: Reason = {
  title: 'ระบบตรวจไม่ผ่าน',
  explain: () => 'อัปเดตแอปเพื่อดูสาเหตุ หรือติดต่อทีมช่วยเหลือ',
};

export const reasonOf = (errorCode: string): Reason =>
  (Object.hasOwn(REASONS, errorCode) && REASONS[errorCode]) || UNKNOWN_REASON;

/** เช่น "3 บิล" หรือ "3 บิล และอีก 1 รายการ" */
export function countText({ billCount, otherCount }: { billCount: number; otherCount: number }) {
  const bills = `${billCount.toLocaleString('en')} บิล`;
  const others = `${otherCount.toLocaleString('en')} รายการ`;
  if (otherCount === 0) return bills;
  return billCount === 0 ? others : `${bills} และอีก ${others}`;
}
