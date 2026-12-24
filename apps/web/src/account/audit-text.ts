import type { AuditLog } from '@pos/core';
import { formatBaht } from '../platform/index.ts';
import { percentText } from './texts.ts';

type Details = Exclude<AuditLog['after'], null>;
type EntryText = {
  what: string;
  amountSatang?: number | undefined;
  /** เรื่องที่ต้องมีเจ้าของอนุมัติ */
  needsApproval?: boolean;
};

const DEVICE_LATE_MS = 5 * 60 * 1000;

const text = (details: Details, field: string) => {
  const value = details[field];
  return typeof value === 'string' ? value : '';
};
const number = (details: Details, field: string) => {
  const value = details[field];
  return typeof value === 'number' ? value : undefined;
};
const cap = (details: Details) => percentText(number(details, 'discountCapBp') ?? 0);

function staffUpdate(before: Details, after: Details): string {
  const changes = [
    text(before, 'name') !== text(after, 'name') && `เปลี่ยนชื่อเป็น ${text(after, 'name')}`,
    after.pinChanged === true && 'เปลี่ยน PIN',
  ].filter(Boolean);
  return `${changes.join(' และ') || 'แก้ข้อมูล'} ของ ${text(before, 'name')}`;
}

const bahtText = (details: Details, field: string) => {
  const satang = number(details, field);
  return satang === undefined ? 'ไม่ได้ใส่' : `${formatBaht(satang)} บาท`;
};
const PRODUCT_FIELDS = {
  categoryId: 'หมวด',
  sku: 'รหัสสินค้า',
  sellBy: 'วิธีขาย',
  unitName: 'หน่วย',
  taxCategory: 'VAT',
  trackStock: 'การตัดสต๊อก',
  barcodes: 'บาร์โค้ด',
};

/** ราคาและต้นทุนบอกค่าก่อนและหลัง ช่องอื่นบอกว่าแก้ช่องไหน */
function productUpdate(before: Details, after: Details): string {
  const money = (field: string, label: string) =>
    field in after && `${label}จาก ${bahtText(before, field)} เป็น ${bahtText(after, field)}`;
  const others = Object.entries(PRODUCT_FIELDS).flatMap(([field, label]) =>
    field in after ? [label] : [],
  );
  const changes = [
    'name' in after && `เปลี่ยนชื่อเป็น ${text(after, 'name')}`,
    money('priceSatang', 'ราคา'),
    money('costSatang', 'ต้นทุน'),
    'isAvailable' in after && (after.isAvailable ? 'กลับมาขาย' : 'หมดชั่วคราว'),
    others.length > 0 && `แก้${others.join(' ')}`,
  ].filter(Boolean);
  return `แก้สินค้า ${text(before, 'name')}: ${changes.join(', ')}`;
}

/** งานที่เพิ่มเรื่องใหม่ในประวัติต้องเพิ่มข้อความที่นี่ด้วย */
const ENTRY_TEXTS: Record<string, (before: Details, after: Details) => EntryText> = {
  'shop.create': (_, after) => ({ what: `เปิดร้าน ${text(after, 'name')}` }),
  'shop.resume': (_, after) => ({ what: `เปิดร้าน ${text(after, 'name')}` }),
  'shop.update_settings': (before, after) => ({
    what: `เปลี่ยนส่วนลดที่คนขายให้เองได้ จาก ${cap(before)} เป็น ${cap(after)}`,
  }),
  'staff.create': (_, after) => ({ what: `เพิ่มพนักงาน ${text(after, 'name')}` }),
  'staff.update': (before, after) => ({ what: staffUpdate(before, after) }),
  'staff.archive': (before) => ({ what: `เลิกใช้พนักงาน ${text(before, 'name')}` }),
  'register.create': (_, after) => ({
    what: `เพิ่มจุดคิดเงิน ${text(after, 'code')} ${text(after, 'name')}`,
  }),
  'device.enroll': (_, after) => ({ what: `จับคู่เครื่อง ${text(after, 'label')}` }),
  'device.revoke': (before) => ({ what: `ถอดเครื่อง ${text(before, 'label')}` }),
  'product.create': (_, after) => ({
    what: `เพิ่มสินค้า ${text(after, 'name')} ราคา ${bahtText(after, 'priceSatang')}`,
  }),
  'product.update': (before, after) => ({ what: productUpdate(before, after) }),
  'product.archive': (before) => ({ what: `เลิกขาย ${text(before, 'name')}` }),
  'category.create': (_, after) => ({ what: `เพิ่มหมวด ${text(after, 'name')}` }),
  'category.update': (before, after) => ({
    what:
      'name' in after
        ? `เปลี่ยนชื่อหมวด ${text(before, 'name')} เป็น ${text(after, 'name')}`
        : `ย้ายลำดับหมวด ${text(before, 'name')}`,
  }),
  'category.archive': (before, after) => ({
    what: `เลิกใช้หมวด ${text(before, 'name')} สินค้า ${number(after, 'uncategorizedProducts') ?? 0} รายการไม่มีหมวด`,
  }),
  'order.discount': (_, after) => ({
    what: `ลดราคาบิล ${text(after, 'receiptNo')}`,
    amountSatang: number(after, 'discountSatang'),
    needsApproval: after.needsApproval === true,
  }),
  'held_bill.discard': (_, after) => ({
    what: `ลบบิลที่พักไว้ ${number(after, 'itemCount') ?? 0} รายการ`,
    amountSatang: number(after, 'totalSatang'),
  }),
};

export type EntryView = {
  what: string;
  amountSatang: number | undefined;
  /** ชื่อผู้อนุมัติ null คือไม่มี */
  approver: string | null;
  /** ต้องมีผู้อนุมัติแต่ไม่มี เจ้าของควรดู */
  approvalMissing: boolean;
  /** เวลาที่เซิร์ฟเวอร์ได้รับ เมื่อห่างจากเวลาที่เกิดจนควรรู้ */
  receivedAt: string | null;
};

export function describeEntry(entry: AuditLog): EntryView {
  const { action, before, after, approver, occurredAt, receivedAt } = entry;
  // แอปรุ่นนี้อาจเก่ากว่าเรื่องที่เกิดขึ้น จึงบอกเท่าที่รู้แทนการซ่อน
  const describe = Object.hasOwn(ENTRY_TEXTS, action) ? ENTRY_TEXTS[action] : undefined;
  const known = describe?.(before ?? {}, after ?? {}) ?? { what: `เรื่องอื่น (${action})` };
  // นาฬิกาเครื่องที่เดินเร็วทำให้ได้รับก่อนเวลาที่เกิด จึงดูทั้งสองทาง
  const apart = Math.abs(Date.parse(receivedAt) - Date.parse(occurredAt));
  return {
    what: known.what,
    amountSatang: known.amountSatang,
    approver: approver?.name ?? null,
    approvalMissing: !approver && known.needsApproval === true,
    receivedAt: apart > DEVICE_LATE_MS ? receivedAt : null,
  };
}
