import type { QuarantinedItem } from '@pos/core';

const TIME_PARTS = {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Bangkok',
} as const;
const timeFormat = new Intl.DateTimeFormat('th-TH', TIME_PARTS);
const timeWithYearFormat = new Intl.DateTimeFormat('th-TH', { ...TIME_PARTS, year: 'numeric' });
const yearFormat = new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Bangkok' });
const dateFormat = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeZone: 'UTC' });

/** มีปีเมื่ออยู่คนละปีกับ `comparedTo` นาฬิกาที่ผิดไปหนึ่งปีพอดีจึงไม่ดูเหมือนถูก */
export function timeText(iso: string, comparedTo: string): string {
  const [time, other] = [new Date(iso), new Date(comparedTo)];
  const isSameYear = yearFormat.format(time) === yearFormat.format(other);
  return (isSameYear ? timeFormat : timeWithYearFormat).format(time);
}

/** วันที่แบบ `2026-12-24` มีปีเสมอ */
export const dateText = (date: string) => dateFormat.format(new Date(date));

const TYPE_NAMES: Record<string, string> = {
  'order.create': 'บิล',
  'shift.open': 'เปิดกะ',
  'shift.close': 'ปิดกะ',
  'cash.move': 'เงินเข้า-ออกลิ้นชัก',
  'audit.append': 'ลบบิลที่พักไว้',
  'stock.move': 'ปรับสต๊อก',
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
  explain: (
    item: QuarantinedItem,
    /** `claimedAt` คือเวลาที่เกิดตามเนื้อหาที่เครื่องส่งมา */
    times: { claimedAt: string | null; existingSoldAt: string | null },
  ) => string;
};

const REASONS: Record<string, Reason> = {
  device_revoked: {
    title: 'เครื่องถูกถอดแล้ว',
    explain: ({ deviceLabel }) =>
      `${deviceLabel} ส่งรายการนี้มาหลังถูกถอด ถ้าเป็นเครื่องของร้านและเกิดขึ้นจริง กดรับได้`,
  },
  wrong_document_no: {
    title: 'เลขใบเสร็จไม่สมเหตุผล',
    explain: () => 'เลขใบเสร็จมากกว่าที่เครื่องนี้ออกได้จริง เทียบกับใบที่พิมพ์ให้ลูกค้าก่อน ถ้าตรงกันและขายจริง กดรับได้',
  },
  wrong_time: {
    title: 'วันที่ในเครื่องผิด',
    explain: ({ type, errorDetail, receivedAt }, { claimedAt }) => {
      if (errorDetail === 'businessDate') return 'วันที่ของยอดขายในบิลไม่ตรงกับเวลาขาย';
      if (errorDetail === 'shiftId' && type === 'shift.close') {
        return 'เวลาปิดกะอยู่ก่อนเวลาเปิดกะเกิน 1 วัน นาฬิกาอาจเร็วไปตอนเปิดกะ';
      }
      if (errorDetail === 'shiftId' && type === 'cash.move') {
        return 'เวลาที่บันทึกอยู่ก่อนเวลาเปิดกะเกิน 1 วัน';
      }
      if (errorDetail === 'shiftId') return 'เวลาขายในบิลอยู่ก่อนเวลาเปิดกะเกิน 1 วัน';
      const received = `เซิร์ฟเวอร์ได้รับเมื่อ ${timeText(receivedAt, claimedAt ?? receivedAt)}`;
      // เวลาขายถูก แต่เวลาอื่นในบิลผิด
      if (errorDetail && /^(document|payments)\./.test(errorDetail)) {
        return `เวลาออกใบเสร็จหรือเวลารับเงินในบิลไม่ถูกต้อง ${received}`;
      }
      return `${claimedAt ? `ในเครื่องเป็น ${timeText(claimedAt, receivedAt)} แต่` : ''}${received}`;
    },
  },
  vat_rate_mismatch: {
    title: 'VAT ในบิลไม่ตรงกับร้าน',
    explain: () => 'บิลคิด VAT ไม่ตรงกับสถานะ VAT ของร้านในวันที่ขาย ถ้ารับ ยอด VAT จะเป็นไปตามที่พิมพ์ในใบ',
  },
  already_exists: {
    title: 'เลขใบเสร็จซ้ำ',
    explain: ({ receivedAt }, { existingSoldAt }) =>
      existingSoldAt
        ? `เลขนี้มีบิลอื่นใช้แล้วเมื่อ ${timeText(existingSoldAt, receivedAt)} จึงรับเข้าระบบยังไม่ได้`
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
