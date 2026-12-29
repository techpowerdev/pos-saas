import {
  type AuditLog,
  type CashMoveKind,
  cashDifference,
  TICKET_CANCEL_NAMES,
  tableLabel,
} from '@pos/core';
import { dateText, formatBaht, formatQuantity } from '../platform/index.ts';
import { SHIFT_REASON_NAMES } from '../shift-report/index.ts';
import { AFTER_COUNT_TEXT, cashMoveTitle, refundText } from '../sync/index.ts';
import { businessTypeName, percentText } from './texts.ts';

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

function serviceChargeUpdate(before: Details, after: Details): string {
  const was = number(before, 'serviceChargeBp') ?? 0;
  const now = number(after, 'serviceChargeBp') ?? 0;
  if (now === 0) return 'เลิกคิดค่าบริการ';
  return was === 0
    ? `เริ่มคิดค่าบริการ ${percentText(now)}`
    : `เปลี่ยนค่าบริการ จาก ${percentText(was)} เป็น ${percentText(now)}`;
}

/** หนึ่งครั้งอาจแก้หลายช่อง */
function settingsUpdate(before: Details, after: Details): string {
  const typeName = (details: Details) => businessTypeName(text(details, 'businessType'));
  const changes = [
    'discountCapBp' in after && `เปลี่ยนส่วนลดที่คนขายให้เองได้ จาก ${cap(before)} เป็น ${cap(after)}`,
    'businessType' in after && `เปลี่ยนประเภทร้าน จาก ${typeName(before)} เป็น ${typeName(after)}`,
    'usesQueue' in after && (after.usesQueue ? 'เปิดใช้เลขคิว' : 'เลิกใช้เลขคิว'),
    'usesTables' in after && (after.usesTables ? 'เปิดใช้โต๊ะ' : 'เลิกใช้โต๊ะ'),
    'serviceChargeBp' in after && serviceChargeUpdate(before, after),
  ].filter(Boolean);
  return changes.join(', ') || 'แก้การตั้งค่าร้าน';
}

function promptpayUpdate(before: Details, after: Details): string {
  const was = text(before, 'idEnd');
  const now = text(after, 'idEnd');
  if (!now) return `เลิกใช้พร้อมเพย์ เลขลงท้าย ${was}`;
  if (!was) return `เริ่มใช้พร้อมเพย์ เลขลงท้าย ${now}`;
  return was === now
    ? `แก้พร้อมเพย์ เลขลงท้าย ${now} เหมือนเดิม`
    : `เปลี่ยนพร้อมเพย์ เลขลงท้ายจาก ${was} เป็น ${now}`;
}

function taxIdUpdate(before: Details, after: Details): string {
  const was = text(before, 'taxIdEnd');
  const now = text(after, 'taxIdEnd');
  if (!now) return `เอาเลขผู้เสียภาษีออก เลขลงท้าย ${was}`;
  return was ? `เปลี่ยนเลขผู้เสียภาษี เลขลงท้ายจาก ${was} เป็น ${now}` : `ใส่เลขผู้เสียภาษี เลขลงท้าย ${now}`;
}

/** ร้านที่จด VAT หนึ่งครั้งอาจแก้หลายช่อง */
function vatDetailsUpdate(before: Details, after: Details): string {
  const changes = [
    'legalName' in after &&
      `เปลี่ยนชื่อผู้เสียภาษี จาก ${text(before, 'legalName')} เป็น ${text(after, 'legalName')}`,
    'taxIdEnd' in after && taxIdUpdate(before, after),
    'addressChanged' in after && 'เปลี่ยนที่อยู่ผู้เสียภาษี',
  ].filter(Boolean);
  return changes.join(', ') || 'แก้ข้อมูลผู้เสียภาษี';
}

/** เช่น "เริ่มจด VAT วันที่ 1 ม.ค. 2570" */
const vatChangeText = (details: Details) =>
  `${details.vatRegistered === true ? 'เริ่มจด' : 'เลิกจด'} VAT วันที่ ${dateText(text(details, 'effectiveFrom'))}`;

function vatChange(before: Details, after: Details): string {
  const now = vatChangeText(after);
  if (!text(before, 'effectiveFrom')) return `ตั้งให้${now}`;
  const was = vatChangeText(before);
  return was === now ? `แก้ข้อมูลที่ตั้งให้${now}` : `แก้จาก${was} เป็น${now}`;
}

const bahtText = (details: Details, field: string) => {
  const satang = number(details, field);
  return satang === undefined ? 'ไม่ได้ใส่' : `${formatBaht(satang)} บาท`;
};
/** เช่น "บิล R01A-000612" แอปรุ่นเก่าอาจเจอชนิดงานใหม่ */
function quarantinedItem(details: Details): string {
  const type = text(details, 'type');
  if (type === 'order.create') return `บิล ${text(details, 'receiptNo')}`.trim();
  if (type === 'refund.create') return `ใบคืนเงิน ${text(details, 'receiptNo')}`.trim();
  if (type === 'cash.move') return 'รายการเงินเข้า-ออก';
  if (type === 'shift.open') return 'รายการเปิดกะ';
  return type === 'shift.close' ? 'รายการปิดกะ' : 'รายการ';
}
const QUARANTINE_REASONS: Record<string, string> = {
  sold_again: 'บันทึกใหม่แล้ว',
  not_sold: 'ไม่ได้เกิดขึ้นจริง',
};
/** ผลหลังเจ้าของกดรับหรือตรวจอีกครั้ง */
const quarantineResult = (after: Details) =>
  text(after, 'result') === 'applied' ? 'ผ่านแล้ว' : 'ยังไม่ผ่าน';

const PRODUCT_FIELDS = {
  categoryId: 'หมวด',
  sku: 'รหัสสินค้า',
  sellBy: 'วิธีขาย',
  unitName: 'หน่วย',
  trackStock: 'การตัดสต๊อก',
  lowStockMilli: 'จำนวนที่เตือนใกล้หมด',
  barcodes: 'บาร์โค้ด',
  modifierGroupIds: 'ตัวเลือก',
};

const taxText = (details: Details) =>
  text(details, 'taxCategory') === 'exempt' ? 'ยกเว้น VAT' : 'มี VAT';

/** ราคา ต้นทุน และ VAT บอกค่าก่อนและหลัง ช่องอื่นบอกว่าแก้ช่องไหน */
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
    'taxCategory' in after && `เปลี่ยนจาก${taxText(before)} เป็น${taxText(after)}`,
    'isAvailable' in after && (after.isAvailable ? 'กลับมาขาย' : 'หมดชั่วคราว'),
    others.length > 0 && `แก้${others.join(' ')}`,
  ].filter(Boolean);
  return `แก้สินค้า ${text(before, 'name')}: ${changes.join(', ')}`;
}

/** เช่น "เพิ่ม 12 โต๊ะ: โต๊ะ 1 ถึง โต๊ะ 12" */
function tableCreate(after: Details): string {
  const names = (Array.isArray(after.tables) ? (after.tables as Details[]) : []).map((table) =>
    text(table, 'name'),
  );
  const [first] = names;
  if (first === undefined) return 'เพิ่มโต๊ะ';
  return names.length === 1
    ? `เพิ่มโต๊ะ: ${first}`
    : `เพิ่ม ${names.length} โต๊ะ: ${first} ถึง ${names.at(-1)}`;
}

function tableUpdate(before: Details, after: Details): string {
  const zoneText = (details: Details) => text(details, 'zone') || 'ไม่มีโซน';
  const changes = [
    text(before, 'name') !== text(after, 'name') && `เปลี่ยนชื่อเป็น ${text(after, 'name')}`,
    text(before, 'zone') !== text(after, 'zone') &&
      `โซนจาก ${zoneText(before)} เป็น ${zoneText(after)}`,
  ].filter(Boolean);
  return `แก้โต๊ะ ${text(before, 'name')}: ${changes.join(', ')}`;
}

/** ประวัติอาจมีเหตุผลจากแอปรุ่นที่ใหม่กว่า */
const TICKET_CANCEL_TEXTS: Record<string, string> = TICKET_CANCEL_NAMES;

/** อีกเครื่องทำไปก่อน การยกเลิกครั้งนี้จึงไม่มีผลหรือมีผลบางส่วน */
const ALREADY_DONE_TEXTS: Record<string, string | undefined> = {
  paid: ' (คิดเงินไปก่อนแล้ว ถ้ายกเลิกจริงต้องคืนเงินลูกค้า)',
  cancelled: ' (มีการยกเลิกไปก่อนแล้ว)',
};

/** ยกเลิกสิ่งที่สั่งเข้าโต๊ะแล้ว ยอดคือที่ไม่ได้เก็บเงิน */
const ticketCancel =
  (what: (after: Details) => string) =>
  (_: Details, after: Details): EntryText => ({
    what: `${text(after, 'tableName')} ${what(after)} เหตุผล: ${TICKET_CANCEL_TEXTS[text(after, 'reason')] ?? 'อื่น ๆ'}${ALREADY_DONE_TEXTS[text(after, 'alreadyDone')] ?? ''}`,
    amountSatang: number(after, 'totalSatang'),
  });

const MOVE_SKIPPED_TEXTS: Record<string, string> = {
  moved: ' (ไม่มีผล มีคนย้ายไปก่อนแล้ว)',
  paid: ' (ไม่มีผล คิดเงินครบไปก่อนแล้ว)',
  paying: ' (ไม่มีผล เครื่องอื่นกำลังคิดเงิน)',
};

/** ย้ายหรือรวมโต๊ะ ยอดคือของโต๊ะที่ย้าย */
const ticketMove =
  (what: (from: string, to: string) => string) =>
  (before: Details, after: Details): EntryText => ({
    what: `${what(tableLabel(text(before, 'tableName')), tableLabel(text(after, 'tableName')))}${MOVE_SKIPPED_TEXTS[text(after, 'skipped')] ?? ''}`,
    amountSatang: number(after, 'totalSatang'),
  });

const itemQuantity = (details: Details, field: string) =>
  `${formatQuantity(number(details, field) ?? 0)} ${text(details, 'unitName')}`;

/** บิลมาถึงก่อนงานสั่ง จึงรู้ทีหลังว่าคิดเงินเกิน เจ้าของต้องตรวจบิลเอง */
function ticketOvercharge(_: Details, after: Details): EntryText {
  const receiptNos = Array.isArray(after.receiptNos) ? after.receiptNos.join(', ') : '';
  return {
    what: `${tableLabel(text(after, 'tableName'))} คิดเงินเกินที่สั่ง: ${text(after, 'itemName')} สั่ง ${itemQuantity(after, 'orderedMilli')} คิดเงิน ${itemQuantity(after, 'paidMilli')} บิล ${receiptNos} ถ้าเก็บเงินเกินจริงต้องคืนเงินลูกค้า`,
  };
}

type ModifierDetails = { name: string; price: string; rest: string };
/** ตัวเลือกในประวัติ ตามรหัส ข้อมูลที่อ่านไม่ได้ถูกข้าม */
function modifiersOf(details: Details): Map<string, ModifierDetails> {
  const list = Array.isArray(details.modifiers) ? (details.modifiers as Details[]) : [];
  return new Map(
    list.map((item) => [
      text(item, 'id'),
      {
        name: text(item, 'name'),
        price: bahtText(item, 'priceSatang'),
        rest: JSON.stringify([item.isDefault, item.isAvailable]),
      },
    ]),
  );
}

const modifierList = (details: Details) =>
  [...modifiersOf(details).values()].map(({ name, price }) => `${name} ${price}`).join(', ');

function modifierGroupUpdate(before: Details, after: Details): string {
  const old = modifiersOf(before);
  const now = modifiersOf(after);
  const changes = [
    'name' in after && `เปลี่ยนชื่อเป็น ${text(after, 'name')}`,
    ...[...now].flatMap(([id, item]) => {
      const was = old.get(id);
      if (!was) return [`เพิ่ม ${item.name} ${item.price}`];
      return [
        was.name !== item.name && `เปลี่ยนชื่อ ${was.name} เป็น ${item.name}`,
        was.price !== item.price && `ราคา ${item.name} จาก ${was.price} เป็น ${item.price}`,
        was.rest !== item.rest && `แก้ค่าตั้งต้นหรือสถานะหมดของ ${item.name}`,
      ];
    }),
    ...('modifiers' in after
      ? [...old].flatMap(([id, item]) => (now.has(id) ? [] : [`เอา ${item.name} ออก`]))
      : []),
    ('minSelect' in after || 'maxSelect' in after) && 'แก้วิธีเลือก',
  ].filter(Boolean);
  return `แก้กลุ่มตัวเลือก ${text(before, 'name')}: ${changes.join(', ') || 'สลับลำดับ'}`;
}

const stockEntry =
  (kind: string) =>
  (_: Details, after: Details): EntryText => {
    const amount = `${formatQuantity(number(after, 'qtyMilli') ?? 0)} ${text(after, 'unitName')}`;
    return { what: `${kind} ${text(after, 'name')} ${amount}` };
  };

/** ส่วนต่างบอกว่าของหายหรือเกินเท่าไรจากที่ระบบคิดไว้ */
function stockCount(before: Details, after: Details): EntryText {
  const delta = number(after, 'deltaMilli') ?? 0;
  const difference =
    after.superseded === true
      ? 'ไม่เปลี่ยนยอด เพราะมีการนับที่ใหม่กว่าแล้ว'
      : delta === 0
        ? 'ตรงกับระบบ'
        : `${delta > 0 ? 'เกิน' : 'ขาด'}จากระบบ ${formatQuantity(Math.abs(delta))}`;
  return {
    what: `${stockEntry('นับใหม่')(before, after).what} ${difference}`,
    needsApproval: after.needsApproval === true,
  };
}

/** เช่น "ขาด 20.00 บาท" */
function differenceText(countedSatang: number, expectedSatang: number): string {
  const difference = cashDifference({ countedSatang, expectedSatang });
  if (difference === 0) return 'ครบพอดี';
  return `${difference < 0 ? 'ขาด' : 'เกิน'} ${formatBaht(Math.abs(difference))} บาท`;
}

/** ผลครั้งแรกและยอดที่ระบบคิดขึ้นเฉพาะเมื่อมีเรื่องให้เจ้าของดู */
function shiftClose(_: Details, after: Details): EntryText {
  const amount = (field: string) => number(after, field) ?? 0;
  const reason = SHIFT_REASON_NAMES[text(after, 'reason')];
  const result = differenceText(amount('countedSatang'), amount('expectedSatang'));
  const parts = [
    `ปิดกะ นับได้ ${bahtText(after, 'countedSatang')} ควรมี ${bahtText(after, 'expectedSatang')} ${result}${reason ? ` (${reason})` : ''}`,
    amount('countTimes') > 1 &&
      `นับ ${amount('countTimes')} ครั้ง ครั้งแรก${differenceText(amount('firstCountedSatang'), amount('firstExpectedSatang'))}`,
    'systemExpectedSatang' in after &&
      `ระบบคิดได้ ${bahtText(after, 'systemExpectedSatang')} ต่างกันได้ถ้ามีรายการที่ต้องตรวจ`,
  ];
  return { what: parts.filter(Boolean).join(', ') };
}

const cashEntry =
  (kind: CashMoveKind) =>
  (_: Details, after: Details): EntryText => {
    const title = cashMoveTitle({ kind, reason: text(after, 'reason'), note: text(after, 'note') });
    const amountSatang = number(after, 'amountSatang');
    return {
      what: after.afterCount === true ? `${title}, ${AFTER_COUNT_TEXT}` : title,
      amountSatang: kind === 'pay_out' && amountSatang !== undefined ? -amountSatang : amountSatang,
    };
  };

/** เช่น "ยกเลิกบิล R01A-000593 คืนเงินสด, ทำผิดรายการ (V01A-000007)" */
const refundEntry =
  (kind: string) =>
  (_: Details, after: Details): EntryText => {
    const how = refundText({ method: text(after, 'method'), reason: text(after, 'reason') });
    const amountSatang = number(after, 'totalSatang');
    return {
      what: `${kind} ${text(after, 'receiptNo')} ${how} (${text(after, 'refundNo')})`,
      amountSatang: amountSatang === undefined ? undefined : -amountSatang,
      needsApproval: true,
    };
  };

/** งานที่เพิ่มเรื่องใหม่ในประวัติต้องเพิ่มข้อความที่นี่ด้วย */
const ENTRY_TEXTS: Record<string, (before: Details, after: Details) => EntryText> = {
  'shop.create': (_, after) => ({ what: `เปิดร้าน ${text(after, 'name')}` }),
  'shop.resume': (_, after) => ({ what: `เปิดร้าน ${text(after, 'name')}` }),
  'shop.update_name': (before, after) => ({
    what: `เปลี่ยนชื่อร้าน จาก ${text(before, 'name')} เป็น ${text(after, 'name')}`,
  }),
  'shop.update_settings': (before, after) => ({ what: settingsUpdate(before, after) }),
  'shop.update_promptpay': (before, after) => ({ what: promptpayUpdate(before, after) }),
  'shop.update_tax_id': (before, after) => ({ what: taxIdUpdate(before, after) }),
  'shop.update_vat_details': (before, after) => ({ what: vatDetailsUpdate(before, after) }),
  'shop.schedule_vat': (before, after) => ({ what: vatChange(before, after) }),
  'shop.cancel_vat_change': (before) => ({ what: `ยกเลิกการ${vatChangeText(before)}` }),
  'staff.create': (_, after) => ({ what: `เพิ่มพนักงาน ${text(after, 'name')}` }),
  'staff.update': (before, after) => ({ what: staffUpdate(before, after) }),
  'staff.archive': (before) => ({ what: `เลิกใช้พนักงาน ${text(before, 'name')}` }),
  'owner.change_phone': (before, after) => ({
    what: `เปลี่ยนเบอร์ที่ใช้เข้าร้าน ลงท้ายจาก ${text(before, 'phoneEnd')} เป็น ${text(after, 'phoneEnd')}`,
  }),
  'owner.restore_phone': (before, after) => ({
    what: `เบอร์เดิมเอาเบอร์กลับ ลงท้ายจาก ${text(before, 'phoneEnd')} เป็น ${text(after, 'phoneEnd')}`,
  }),
  'owner.open_recovery': (_, after) => ({ what: `ขอย้ายร้านไปเบอร์ลงท้าย ${text(after, 'phoneEnd')}` }),
  'owner.approve_recovery': (_, after) => ({
    what: `ทีมงานอนุมัติให้ย้ายร้านไปเบอร์ลงท้าย ${text(after, 'phoneEnd')}`,
  }),
  'owner.object_recovery': (_, after) => ({
    what: `คัดค้านการย้ายร้านไปเบอร์ลงท้าย ${text(after, 'phoneEnd')}`,
  }),
  'owner.settle_recovery': (_, after) => ({
    what: `ทีมงานตัดสินให้การย้ายร้านไปเบอร์ลงท้าย ${text(after, 'phoneEnd')} เดินต่อ`,
  }),
  'owner.reject_recovery': (_, after) => ({
    what: `ทีมงานปฏิเสธการย้ายร้านไปเบอร์ลงท้าย ${text(after, 'phoneEnd')}`,
  }),
  'owner.cancel_recovery': (_, after) => ({
    what: `ยกเลิกคำขอย้ายร้านไปเบอร์ลงท้าย ${text(after, 'phoneEnd')}`,
  }),
  'owner.complete_recovery': (before, after) => ({
    what: `กู้ร้านด้วยเบอร์ใหม่ ลงท้ายจาก ${text(before, 'phoneEnd')} เป็น ${text(after, 'phoneEnd')}`,
  }),
  'owner.update_id_card_name': () => ({ what: 'แก้ชื่อตามบัตรประชาชนของเจ้าของ' }),
  'register.create': (_, after) => ({
    what: `เพิ่มจุดคิดเงิน ${text(after, 'code')} ${text(after, 'name')}`,
  }),
  'register.update': (_, after) => ({
    what: after.takesPayment
      ? `ให้ ${text(after, 'name')} รับเงินได้`
      : `ให้ ${text(after, 'name')} รับออเดอร์อย่างเดียว`,
  }),
  'device.enroll': (_, after) => ({ what: `จับคู่เครื่อง ${text(after, 'label')}` }),
  'device.revoke': (before) => ({ what: `ถอดเครื่อง ${text(before, 'label')}` }),
  'product.create': (_, after) => ({
    what: `เพิ่มสินค้า ${text(after, 'name')} ราคา ${bahtText(after, 'priceSatang')}`,
  }),
  'product.import': (_, after) => ({
    what: `${text(after, 'source') === 'starter_menu' ? 'เพิ่มเมนูตัวอย่าง' : 'นำเข้าสินค้าจาก Excel'} ${(number(after, 'productCount') ?? 0).toLocaleString('en')} ตัว`,
  }),
  'product.rebuild': (_, after) => ({
    what: `ระบบสร้างสินค้า ${text(after, 'name')} คืนจากบิลหลังกู้ฐานข้อมูล เป็นสินค้าที่เลิกขาย`,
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
  'modifier_group.create': (_, after) => ({
    what: `เพิ่มกลุ่มตัวเลือก ${text(after, 'name')}: ${modifierList(after)}`,
  }),
  'modifier_group.update': (before, after) => ({ what: modifierGroupUpdate(before, after) }),
  'modifier_group.archive': (before, after) => ({
    what: `เลิกใช้กลุ่มตัวเลือก ${text(before, 'name')} เอาออกจาก ${number(after, 'affectedProducts') ?? 0} เมนู`,
  }),
  'table.create': (_, after) => ({ what: tableCreate(after) }),
  'table.update': (before, after) => ({ what: tableUpdate(before, after) }),
  'table.archive': (before) => ({ what: `เลิกใช้โต๊ะ ${text(before, 'name')}` }),
  'table.reorder': () => ({ what: 'เรียงลำดับโต๊ะใหม่' }),
  'stock.receive': stockEntry('รับเข้า'),
  'stock.waste': stockEntry('ของเสีย'),
  'stock.own_use': stockEntry('ใช้เอง'),
  'stock.count': stockCount,
  'order.discount': (_, after) => ({
    what: `ลดราคาบิล ${text(after, 'receiptNo')}`,
    amountSatang: number(after, 'discountSatang'),
    needsApproval: after.needsApproval === true,
  }),
  'order.waive_service_charge': (_, after) => ({
    what: `ไม่คิดค่าบริการ ${percentText(number(after, 'serviceChargeBp') ?? 0)} ในบิล ${text(after, 'receiptNo')} ${tableLabel(text(after, 'tableName'))}`,
    amountSatang: number(after, 'serviceChargeSatang'),
  }),
  'order.refund': refundEntry('คืนเงินบิล'),
  'order.void': refundEntry('ยกเลิกบิล'),
  'shift.open': (_, after) => ({
    what: 'เปิดกะ เงินทอนตั้งต้น',
    amountSatang: number(after, 'openingFloatSatang'),
  }),
  'shift.close': shiftClose,
  'cash.pay_in': cashEntry('pay_in'),
  'cash.pay_out': cashEntry('pay_out'),
  'held_bill.discard': (_, after) => ({
    what: `ลบบิลที่พักไว้ ${number(after, 'itemCount') ?? 0} รายการ`,
    amountSatang: number(after, 'totalSatang'),
  }),
  'ticket.cancel_item': ticketCancel(
    (after) => `ยกเลิก ${text(after, 'itemName')} ${itemQuantity(after, 'qtyMilli')}`,
  ),
  'ticket.cancel': ticketCancel((after) => `ยกเลิกทั้งโต๊ะ ${number(after, 'itemCount') ?? 0} รายการ`),
  'ticket.take_over': (before, after) => ({
    what: `คิดเงิน ${text(after, 'tableName')} แทน ${text(before, 'staffName')} ที่ ${text(before, 'registerName')}`,
    amountSatang: undefined,
  }),
  'ticket.move': ticketMove((from, to) => `ย้าย ${from} ไป ${to}`),
  'ticket.merge': ticketMove((from, to) => `รวม ${from} เข้า ${to}`),
  'ticket.overcharge': ticketOvercharge,
  'quarantine.accept': (_, after) => ({
    what: `รับ${quarantinedItem(after)} ที่ระบบตรวจไม่ผ่าน ${quarantineResult(after)}`,
    amountSatang: number(after, 'totalSatang'),
  }),
  'quarantine.retry': (_, after) => ({
    what: `ตรวจ${quarantinedItem(after)} อีกครั้ง${after.automatic === true ? ' (ระบบตรวจตามให้)' : ''} ${quarantineResult(after)}`,
    amountSatang: number(after, 'totalSatang'),
  }),
  'quarantine.dismiss': (_, after) => ({
    what: `ปิดเรื่อง${quarantinedItem(after)} โดยไม่นับ เหตุผล: ${QUARANTINE_REASONS[text(after, 'reason')] ?? text(after, 'note')}`,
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
