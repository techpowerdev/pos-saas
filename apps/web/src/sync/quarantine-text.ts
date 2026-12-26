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
const clockFormat = new Intl.DateTimeFormat('th-TH', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Bangkok',
});
const dayFormat = new Intl.DateTimeFormat('en', { dateStyle: 'short', timeZone: 'Asia/Bangkok' });
const yearFormat = new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Bangkok' });
const dateFormat = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeZone: 'UTC' });

/** มีปีเมื่ออยู่คนละปีกับ `comparedTo` นาฬิกาที่ผิดไปหนึ่งปีพอดีจึงไม่ดูเหมือนถูก */
export function timeText(iso: string, comparedTo: string): string {
  const [time, other] = [new Date(iso), new Date(comparedTo)];
  const isSameYear = yearFormat.format(time) === yearFormat.format(other);
  return (isSameYear ? timeFormat : timeWithYearFormat).format(time);
}

/** เช่น "24 ธ.ค. 07:00–20:31" บอกวันสิ้นสุดเมื่อข้ามวัน */
export function timeRangeText(from: string, to: string, comparedTo: string): string {
  const isSameDay = dayFormat.format(new Date(from)) === dayFormat.format(new Date(to));
  const end = isSameDay ? clockFormat.format(new Date(to)) : timeText(to, comparedTo);
  return `${timeText(from, comparedTo)}${isSameDay ? '–' : ' – '}${end}`;
}

/** วันที่แบบ `2026-12-24` มีปีเสมอ */
export const dateText = (date: string) => dateFormat.format(new Date(date));

const TYPE_NAMES: Record<string, string> = {
  'order.create': 'บิล',
  'refund.create': 'ใบคืนเงินที่อ่านเลขไม่ได้',
  'shift.open': 'เปิดกะ',
  'shift.close': 'ปิดกะ',
  'cash.move': 'เงินเข้า-ออกลิ้นชัก',
  'audit.append': 'ลบบิลที่พักไว้',
  'stock.move': 'ปรับสต๊อก',
  'ticket.order': 'สั่งเข้าโต๊ะ',
  'ticket.cancel': 'ยกเลิกรายการของโต๊ะ',
  'ticket.move': 'ย้ายหรือรวมโต๊ะ',
};

/** เลขเอกสาร หรือชื่อเรื่องถ้าไม่มีเลข แอปรุ่นเก่าอาจเจอชนิดงานใหม่ */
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
  ticket_already_paid: {
    title: 'โต๊ะนี้คิดเงินไปแล้ว',
    explain: ({ errorDetail }) =>
      `รายการในบิลนี้อยู่ในบิล ${errorDetail ?? 'อื่น'} แล้ว ถามคนขายว่าได้เงินทั้งสองบิลจริงหรือไม่ ถ้าจริงกดรับ แล้วคืนเงินลูกค้าหนึ่งบิล ถ้าไม่จริงให้ปิดเรื่อง`,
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

/** สาเหตุของใบคืนเงินที่ข้อความของบิลใช้ไม่ได้ */
const REFUND_REASONS: Record<string, Reason> = {
  wrong_document_no: {
    title: 'เลขใบคืนเงินไม่สมเหตุผล',
    explain: () => 'เลขใบคืนเงินมากกว่าที่เครื่องนี้ออกได้จริง ถ้าคืนเงินจริง กดรับได้',
  },
  wrong_time: {
    title: 'วันที่ในเครื่องผิด',
    explain: ({ errorDetail, receivedAt }, { claimedAt }) => {
      if (errorDetail === 'businessDate') return 'วันที่ของยอดคืนไม่ตรงกับเวลาที่คืนเงิน';
      if (errorDetail === 'shiftId') return 'เวลาที่คืนเงินอยู่ก่อนเวลาเปิดกะเกิน 1 วัน';
      if (errorDetail === 'orderId') {
        return 'เวลาที่คืนเงินอยู่ก่อนเวลาขายเกิน 1 ชั่วโมง นาฬิกาของเครื่องที่คืนอาจช้าไป ถ้ากดรับ ยอดคืนจะหักในวันที่ตามเวลานั้น';
      }
      const received = `เซิร์ฟเวอร์ได้รับเมื่อ ${timeText(receivedAt, claimedAt ?? receivedAt)}`;
      return `${claimedAt ? `ในเครื่องเป็น ${timeText(claimedAt, receivedAt)} แต่` : ''}${received}`;
    },
  },
  approval_required: {
    title: 'ไม่มีเจ้าของอนุมัติ',
    explain: () => 'ผู้อนุมัติในใบคืนเงินไม่ใช่เจ้าของร้าน ถ้าคืนเงินจริงและคุณอนุมัติ กดรับได้ ระบบจะบันทึกคุณเป็นผู้อนุมัติ',
  },
  already_exists: {
    title: 'เลขใบคืนเงินซ้ำ',
    explain: ({ receivedAt }, { existingSoldAt }) =>
      existingSoldAt
        ? `เลขนี้มีใบคืนเงินอื่นใช้แล้วเมื่อ ${timeText(existingSoldAt, receivedAt)} จึงรับเข้าระบบยังไม่ได้`
        : 'มีรายการอื่นใช้เลขหรือรหัสนี้แล้ว จึงรับเข้าระบบยังไม่ได้',
  },
  amount_mismatch: {
    title: 'ยอดคืนไม่ตรงกับบิล',
    explain: () => 'เงินที่คืนไม่ตรงกับที่ระบบคำนวณจากบิลเดิม',
  },
  missing_reference: {
    title: 'ข้อมูลที่ใบคืนเงินใช้ยังไม่มีในระบบ',
    explain: () =>
      'เช่น บิลเดิมหรือกะ ถ้ามีบิลหรือรายการเปิดกะรออยู่ในหน้านี้ ให้จัดการรายการนั้นก่อน แล้วใบนี้จะถูกตรวจตามให้เอง',
  },
  refund_exceeds_order: {
    title: 'คืนเกินบิล',
    explain: () =>
      'รายการนี้อาจถูกคืนไปแล้วจากอีกเครื่อง ยอดคืนใบนี้ยังไม่หักในรายงาน แต่ถ้าคืนเป็นเงินสด ได้หักจากเงินที่ควรมีในกะแล้ว ตรวจกับคนขายว่าจ่ายเงินซ้ำหรือไม่ แล้วปิดเรื่อง',
  },
  refund_not_supported: {
    title: 'บิลนี้ยังคืนในระบบไม่ได้',
    explain: () => 'บิลเดิมออกเป็นใบกำกับภาษี ซึ่งระบบยังออกเอกสารคืนเงินให้ไม่ได้',
  },
};

/** สาเหตุใหม่ที่แอปรุ่นนี้ยังไม่รู้จัก */
const UNKNOWN_REASON: Reason = {
  title: 'ระบบตรวจไม่ผ่าน',
  explain: () => 'อัปเดตแอปเพื่อดูสาเหตุ หรือติดต่อทีมช่วยเหลือ',
};

export function reasonOf({ type, errorCode }: QuarantinedItem): Reason {
  const reasons = type === 'refund.create' ? { ...REASONS, ...REFUND_REASONS } : REASONS;
  return (Object.hasOwn(reasons, errorCode) && reasons[errorCode]) || UNKNOWN_REASON;
}

/** เช่น "3 บิล" หรือ "3 บิล และอีก 1 รายการ" */
export function countText({ billCount, otherCount }: { billCount: number; otherCount: number }) {
  const bills = `${billCount.toLocaleString('en')} บิล`;
  const others = `${otherCount.toLocaleString('en')} รายการ`;
  if (otherCount === 0) return bills;
  return billCount === 0 ? others : `${bills} และอีก ${others}`;
}
