import type { AuditLog } from '@pos/core';
import { expect, it } from 'vitest';
import { describeEntry } from './audit-text.ts';
import { dayText } from './texts.ts';

const entry = (change: Partial<AuditLog>): AuditLog => ({
  id: '00000000-0000-4000-8000-000000000001',
  action: 'staff.create',
  actor: null,
  approver: null,
  before: null,
  after: null,
  occurredAt: '2026-12-24T09:00:00.000Z',
  receivedAt: '2026-12-24T09:00:00.000Z',
  ...change,
});
const owner = { id: '00000000-0000-4000-8000-000000000002', name: 'สมชาย' };

it.each<[Partial<AuditLog>, string]>([
  [
    { action: 'owner.change_phone', before: { phoneEnd: '4567' }, after: { phoneEnd: '9876' } },
    'เปลี่ยนเบอร์ที่ใช้เข้าร้าน ลงท้ายจาก 4567 เป็น 9876',
  ],
  [
    { action: 'owner.restore_phone', before: { phoneEnd: '9876' }, after: { phoneEnd: '4567' } },
    'เบอร์เดิมเอาเบอร์กลับ ลงท้ายจาก 9876 เป็น 4567',
  ],
  [
    {
      action: 'owner.complete_recovery',
      before: { phoneEnd: '4567' },
      after: { phoneEnd: '9876' },
    },
    'กู้ร้านด้วยเบอร์ใหม่ ลงท้ายจาก 4567 เป็น 9876',
  ],
  [
    { action: 'owner.settle_recovery', after: { phoneEnd: '9876' } },
    'ทีมงานตัดสินให้การย้ายร้านไปเบอร์ลงท้าย 9876 เดินต่อ',
  ],
  [
    { action: 'product.import', after: { productCount: 1234, categoryNames: [], openingCount: 5 } },
    'นำเข้าสินค้าจาก Excel 1,234 ตัว',
  ],
  [
    {
      action: 'quarantine.accept',
      after: { type: 'order.create', receiptNo: 'R01A-000612', result: 'applied' },
    },
    'รับบิล R01A-000612 ที่ระบบตรวจไม่ผ่าน ผ่านแล้ว',
  ],
  [
    {
      action: 'quarantine.retry',
      after: { type: 'shift.open', result: 'quarantined', automatic: true },
    },
    'ตรวจรายการเปิดกะ อีกครั้ง (ระบบตรวจตามให้) ยังไม่ผ่าน',
  ],
  [
    {
      action: 'quarantine.dismiss',
      after: { type: 'order.create', receiptNo: null, reason: 'other', note: 'ลองระบบ' },
    },
    'ปิดเรื่องบิล โดยไม่นับ เหตุผล: ลองระบบ',
  ],
  [
    {
      action: 'shop.update_settings',
      before: { discountCapBp: 1000 },
      after: { discountCapBp: 0 },
    },
    'เปลี่ยนส่วนลดที่คนขายให้เองได้ จาก 10% เป็น 0%',
  ],
  [
    {
      action: 'shop.update_settings',
      before: { businessType: 'cafe', usesQueue: null },
      after: { businessType: 'retail', usesQueue: false },
    },
    'เปลี่ยนประเภทร้าน จาก กาแฟ / สั่งหน้าเคาน์เตอร์ เป็น ค้าปลีก, เลิกใช้เลขคิว',
  ],
  [
    { action: 'shop.update_name', before: { name: 'ร้านเดิม' }, after: { name: 'ร้านใหม่' } },
    'เปลี่ยนชื่อร้าน จาก ร้านเดิม เป็น ร้านใหม่',
  ],
  [
    { action: 'shop.update_settings', before: { usesQueue: false }, after: { usesQueue: true } },
    'เปิดใช้เลขคิว',
  ],
  [
    { action: 'product.import', after: { source: 'starter_menu', productCount: 11 } },
    'เพิ่มเมนูตัวอย่าง 11 ตัว',
  ],
  ...(
    [
      [null, '5678', 'เริ่มใช้พร้อมเพย์ เลขลงท้าย 5678'],
      ['5678', '0001', 'เปลี่ยนพร้อมเพย์ เลขลงท้ายจาก 5678 เป็น 0001'],
      ['5678', '5678', 'แก้พร้อมเพย์ เลขลงท้าย 5678 เหมือนเดิม'],
      ['5678', null, 'เลิกใช้พร้อมเพย์ เลขลงท้าย 5678'],
    ] as const
  ).map(([was, now, what]): [Partial<AuditLog>, string] => [
    { action: 'shop.update_promptpay', before: { idEnd: was }, after: { idEnd: now } },
    what,
  ]),
  ...(
    [
      [null, '0121', 'ใส่เลขผู้เสียภาษี เลขลงท้าย 0121'],
      ['0121', '0001', 'เปลี่ยนเลขผู้เสียภาษี เลขลงท้ายจาก 0121 เป็น 0001'],
      ['0121', null, 'เอาเลขผู้เสียภาษีออก เลขลงท้าย 0121'],
    ] as const
  ).map(([was, now, what]): [Partial<AuditLog>, string] => [
    { action: 'shop.update_tax_id', before: { taxIdEnd: was }, after: { taxIdEnd: now } },
    what,
  ]),
  ...(
    [
      [{}, 'ตั้งให้เริ่มจด VAT วันที่ 1 ม.ค. 2570'],
      [
        { vatRegistered: true, effectiveFrom: '2027-01-15' },
        'แก้จากเริ่มจด VAT วันที่ 15 ม.ค. 2570 เป็นเริ่มจด VAT วันที่ 1 ม.ค. 2570',
      ],
      [
        { vatRegistered: true, effectiveFrom: '2027-01-01' },
        'แก้ข้อมูลที่ตั้งให้เริ่มจด VAT วันที่ 1 ม.ค. 2570',
      ],
    ] as const
  ).map(([before, what]): [Partial<AuditLog>, string] => [
    {
      action: 'shop.schedule_vat',
      before,
      after: { vatRegistered: true, effectiveFrom: '2027-01-01', taxIdEnd: '0121' },
    },
    what,
  ]),
  [
    {
      action: 'shop.update_vat_details',
      before: { legalName: 'ก', taxIdEnd: '0001', addressChanged: true },
      after: { legalName: 'ข', taxIdEnd: '0121', addressChanged: true },
    },
    'เปลี่ยนชื่อผู้เสียภาษี จาก ก เป็น ข, เปลี่ยนเลขผู้เสียภาษี เลขลงท้ายจาก 0001 เป็น 0121, เปลี่ยนที่อยู่ผู้เสียภาษี',
  ],
  [
    {
      action: 'shop.update_vat_details',
      before: { addressChanged: true },
      after: { addressChanged: true },
    },
    'เปลี่ยนที่อยู่ผู้เสียภาษี',
  ],
  [
    {
      action: 'shop.cancel_vat_change',
      before: { vatRegistered: false, effectiveFrom: '2027-01-01' },
      after: {},
    },
    'ยกเลิกการเลิกจด VAT วันที่ 1 ม.ค. 2570',
  ],
  [{ after: { name: 'ฝน' } }, 'เพิ่มพนักงาน ฝน'],
  [
    { action: 'staff.update', before: { name: 'ฝน' }, after: { name: 'ฝน', pinChanged: true } },
    'เปลี่ยน PIN ของ ฝน',
  ],
  [
    { action: 'staff.update', before: { name: 'ฝน' }, after: { name: 'นก', pinChanged: false } },
    'เปลี่ยนชื่อเป็น นก ของ ฝน',
  ],
  [
    { action: 'product.create', after: { name: 'ลาเต้', priceSatang: 6500 } },
    'เพิ่มสินค้า ลาเต้ ราคา 65.00 บาท',
  ],
  [
    {
      action: 'product.update',
      before: { name: 'ลาเต้', priceSatang: 6500, costSatang: null, barcodes: [], sku: null },
      after: { priceSatang: 7000, costSatang: 0, barcodes: ['12345678'], sku: 'L1' },
    },
    'แก้สินค้า ลาเต้: ราคาจาก 65.00 บาท เป็น 70.00 บาท, ต้นทุนจาก ไม่ได้ใส่ เป็น 0.00 บาท, แก้รหัสสินค้า บาร์โค้ด',
  ],
  [
    {
      action: 'product.update',
      before: { name: 'ลาเต้', isAvailable: true },
      after: { name: 'ลาเต้เย็น', isAvailable: false },
    },
    'แก้สินค้า ลาเต้: เปลี่ยนชื่อเป็น ลาเต้เย็น, หมดชั่วคราว',
  ],
  [
    {
      action: 'product.update',
      before: { name: 'ไข่สด', taxCategory: 'vat', sku: null },
      after: { taxCategory: 'exempt', sku: 'E1' },
    },
    'แก้สินค้า ไข่สด: เปลี่ยนจากมี VAT เป็นยกเว้น VAT, แก้รหัสสินค้า',
  ],
  [
    {
      action: 'product.update',
      before: { name: 'ไข่ต้ม', taxCategory: 'exempt' },
      after: { taxCategory: 'vat' },
    },
    'แก้สินค้า ไข่ต้ม: เปลี่ยนจากยกเว้น VAT เป็นมี VAT',
  ],
  [
    { action: 'stock.receive', after: { name: 'นมสด', unitName: 'ขวด', qtyMilli: 24_000 } },
    'รับเข้า นมสด 24 ขวด',
  ],
  ...[
    { deltaMilli: -3000, difference: 'ขาดจากระบบ 3' },
    { deltaMilli: 500, difference: 'เกินจากระบบ 0.5' },
    { deltaMilli: 0, difference: 'ตรงกับระบบ' },
    { deltaMilli: 0, superseded: true, difference: 'ไม่เปลี่ยนยอด เพราะมีการนับที่ใหม่กว่าแล้ว' },
  ].map(({ difference, ...change }): [Partial<AuditLog>, string] => [
    {
      action: 'stock.count',
      after: { name: 'นมสด', unitName: 'ขวด', qtyMilli: 9000, ...change },
    },
    `นับใหม่ นมสด 9 ขวด ${difference}`,
  ]),
  [{ action: 'product.archive', before: { name: 'ลาเต้', barcodes: [] } }, 'เลิกขาย ลาเต้'],
  [
    {
      action: 'modifier_group.create',
      after: { name: 'ขนาด', modifiers: [{ id: 'a', name: 'ใหญ่', priceSatang: 1000 }] },
    },
    'เพิ่มกลุ่มตัวเลือก ขนาด: ใหญ่ 10.00 บาท',
  ],
  [
    {
      action: 'modifier_group.update',
      before: {
        name: 'ขนาด',
        modifiers: [
          { id: 'a', name: 'ใหญ่', priceSatang: 1000, isDefault: false, isAvailable: true },
          { id: 'b', name: 'เล็ก', priceSatang: 0, isDefault: true, isAvailable: true },
        ],
      },
      after: {
        modifiers: [
          { id: 'a', name: 'ใหญ่', priceSatang: 1500, isDefault: true, isAvailable: true },
          { id: 'c', name: 'ยักษ์', priceSatang: 2500, isDefault: false, isAvailable: true },
        ],
      },
    },
    'แก้กลุ่มตัวเลือก ขนาด: ราคา ใหญ่ จาก 10.00 บาท เป็น 15.00 บาท, แก้ค่าตั้งต้นหรือสถานะหมดของ ใหญ่, เพิ่ม ยักษ์ 25.00 บาท, เอา เล็ก ออก',
  ],
  [
    { action: 'modifier_group.update', before: { name: 'ขนาด' }, after: { minSelect: 0 } },
    'แก้กลุ่มตัวเลือก ขนาด: แก้วิธีเลือก',
  ],
  [
    { action: 'modifier_group.archive', before: { name: 'ขนาด' }, after: { affectedProducts: 2 } },
    'เลิกใช้กลุ่มตัวเลือก ขนาด เอาออกจาก 2 เมนู',
  ],
  [{ action: 'category.create', after: { name: 'กาแฟ' } }, 'เพิ่มหมวด กาแฟ'],
  [
    { action: 'category.update', before: { name: 'กาแฟ' }, after: { name: 'ชา' } },
    'เปลี่ยนชื่อหมวด กาแฟ เป็น ชา',
  ],
  [
    {
      action: 'category.update',
      before: { name: 'กาแฟ', sortOrder: 0 },
      after: { sortOrder: 1 },
    },
    'ย้ายลำดับหมวด กาแฟ',
  ],
  [
    {
      action: 'category.archive',
      before: { name: 'กาแฟ' },
      after: { uncategorizedProducts: 3 },
    },
    'เลิกใช้หมวด กาแฟ สินค้า 3 รายการไม่มีหมวด',
  ],
  [{ action: 'device.revoke', before: { label: 'แท็บเล็ต' } }, 'ถอดเครื่อง แท็บเล็ต'],
  [
    {
      action: 'shift.close',
      after: { countedSatang: 5000, expectedSatang: 5000, reason: null, countTimes: 1 },
    },
    'ปิดกะ นับได้ 50.00 บาท ควรมี 50.00 บาท ครบพอดี',
  ],
  [
    {
      action: 'shift.close',
      after: {
        countedSatang: 5020,
        expectedSatang: 5000,
        reason: 'wrong_change',
        countTimes: 2,
        firstCountedSatang: 3000,
        firstExpectedSatang: 5000,
        systemExpectedSatang: 4000,
      },
    },
    'ปิดกะ นับได้ 50.20 บาท ควรมี 50.00 บาท เกิน 0.20 บาท (ทอนผิด), นับ 2 ครั้ง ครั้งแรกขาด 20.00 บาท, ระบบคิดได้ 40.00 บาท ต่างกันได้ถ้ามีรายการที่ต้องตรวจ',
  ],
  [
    {
      action: 'cash.pay_in',
      after: { amountSatang: 50_000, reason: 'add_change', note: null, afterCount: false },
    },
    'เงินเข้า: เติมเงินทอน',
  ],
  [
    {
      action: 'cash.pay_out',
      after: { amountSatang: 8550, reason: 'other', note: 'ค่าส่งของ', afterCount: true },
    },
    'เงินออก: อื่น ๆ (ค่าส่งของ), บันทึกหลังเห็นผลการนับ',
  ],
])('%j', (change, what) => {
  expect(describeEntry(entry(change))).toMatchObject({
    what,
    approver: null,
    approvalMissing: false,
  });
});

it('ส่วนลดแสดงยอดเงินและผู้อนุมัติ เกินเพดานแล้วไม่มีคนอนุมัติต้องเห็น', () => {
  const after = { receiptNo: 'R01A-000571', discountSatang: 2400, needsApproval: true };
  const discount = { action: 'order.discount', after };
  expect(describeEntry(entry({ ...discount, approver: owner }))).toMatchObject({
    what: 'ลดราคาบิล R01A-000571',
    amountSatang: 2400,
    approver: 'สมชาย',
    approvalMissing: false,
  });
  expect(describeEntry(entry(discount)).approvalMissing).toBe(true);
  const within = { ...discount, after: { ...after, needsApproval: false } };
  expect(describeEntry(entry(within)).approvalMissing).toBe(false);
});

it('คืนเงินและยกเลิกบิลบอกเลข วิธี เหตุผล และผู้อนุมัติ', () => {
  const after = {
    refundNo: 'V01A-000007',
    receiptNo: 'R01A-000593',
    totalSatang: 11_500,
    method: 'cash',
    reason: 'changed_mind',
  };
  expect(describeEntry(entry({ action: 'order.refund', approver: owner, after }))).toMatchObject({
    what: 'คืนเงินบิล R01A-000593 คืนเงินสด, ลูกค้าเปลี่ยนใจ (V01A-000007)',
    amountSatang: -11_500,
    approver: 'สมชาย',
    approvalMissing: false,
  });
  const newer = { ...after, method: 'points', reason: 'added_later' };
  expect(describeEntry(entry({ action: 'order.void', after: newer })).what).toBe(
    'ยกเลิกบิล R01A-000593 อื่น ๆ, อื่น ๆ (V01A-000007)',
  );
});

it('บอกว่าแก้โต๊ะอะไร และใครยกเลิกอะไรที่โต๊ะไหน', () => {
  const what = (action: string, after: object | null, before: object | null = null) =>
    describeEntry(entry({ action, before, after } as Parameters<typeof entry>[0])).what;
  const tables = ['โต๊ะ 1', 'โต๊ะ 2', 'โต๊ะ 3'].map((name) => ({ name, zone: null }));
  expect(what('table.create', { tables })).toBe('เพิ่ม 3 โต๊ะ: โต๊ะ 1 ถึง โต๊ะ 3');
  expect(what('table.create', { tables: tables.slice(0, 1) })).toBe('เพิ่มโต๊ะ: โต๊ะ 1');
  const before = { name: 'โต๊ะ 1', zone: null };
  expect(what('table.update', { name: 'บาร์', zone: 'สวน' }, before)).toBe(
    'แก้โต๊ะ โต๊ะ 1: เปลี่ยนชื่อเป็น บาร์, โซนจาก ไม่มีโซน เป็น สวน',
  );
  expect(what('table.archive', null, before)).toBe('เลิกใช้โต๊ะ โต๊ะ 1');
  expect(what('shop.update_settings', { usesTables: true })).toBe('เปิดใช้โต๊ะ');
  const rate = (from: number, to: number) =>
    what('shop.update_settings', { serviceChargeBp: to }, { serviceChargeBp: from });
  expect([rate(0, 1000), rate(1000, 500), rate(500, 0)]).toEqual([
    'เริ่มคิดค่าบริการ 10%',
    'เปลี่ยนค่าบริการ จาก 10% เป็น 5%',
    'เลิกคิดค่าบริการ',
  ]);
  const waived = {
    receiptNo: 'R01A-000124',
    tableName: 'โต๊ะ 5',
    serviceChargeBp: 1000,
    serviceChargeSatang: 4850,
  };
  expect(
    describeEntry(entry({ action: 'order.waive_service_charge', after: waived })),
  ).toMatchObject({ what: 'ไม่คิดค่าบริการ 10% ในบิล R01A-000124 โต๊ะ 5', amountSatang: 4850 });

  const cancel = { tableName: 'โต๊ะ 5', reason: 'out_of_stock', totalSatang: 13_000 };
  const item = { ...cancel, itemName: 'ลาเต้', qtyMilli: 2000, unitName: 'แก้ว' };
  expect(describeEntry(entry({ action: 'ticket.cancel_item', after: item }))).toMatchObject({
    what: 'โต๊ะ 5 ยกเลิก ลาเต้ 2 แก้ว เหตุผล: ของหมด',
    amountSatang: 13_000,
  });
  expect(what('ticket.cancel', { ...cancel, itemCount: 4, reason: 'added_later' })).toBe(
    'โต๊ะ 5 ยกเลิกทั้งโต๊ะ 4 รายการ เหตุผล: อื่น ๆ',
  );
  expect(what('ticket.cancel_item', { ...item, alreadyDone: 'paid' })).toBe(
    'โต๊ะ 5 ยกเลิก ลาเต้ 2 แก้ว เหตุผล: ของหมด (คิดเงินไปก่อนแล้ว ถ้ายกเลิกจริงต้องคืนเงินลูกค้า)',
  );
  expect(what('ticket.cancel_item', { ...item, alreadyDone: 'cancelled' })).toBe(
    'โต๊ะ 5 ยกเลิก ลาเต้ 2 แก้ว เหตุผล: ของหมด (มีการยกเลิกไปก่อนแล้ว)',
  );
  const claim = { staffName: 'สมชาย', registerName: 'แคชเชียร์ 1' };
  expect(what('ticket.take_over', { tableName: 'โต๊ะ 5' }, claim)).toBe(
    'คิดเงิน โต๊ะ 5 แทน สมชาย ที่ แคชเชียร์ 1',
  );
  const moved = { tableName: '8', totalSatang: 48_500 };
  const move = entry({ action: 'ticket.move', before: { tableName: 'โต๊ะ 5' }, after: moved });
  expect(describeEntry(move)).toMatchObject({ what: 'ย้าย โต๊ะ 5 ไป โต๊ะ 8', amountSatang: 48_500 });
  expect(what('ticket.merge', { ...moved, skipped: 'paying' }, { tableName: '5' })).toBe(
    'รวม โต๊ะ 5 เข้า โต๊ะ 8 (ไม่มีผล เครื่องอื่นกำลังคิดเงิน)',
  );
  const overcharge = {
    tableName: '5',
    itemName: 'ลาเต้',
    unitName: 'แก้ว',
    orderedMilli: 1000,
    paidMilli: 2000,
    receiptNos: ['R01A-000124', 'R02A-000031'],
  };
  expect(what('ticket.overcharge', overcharge)).toBe(
    'โต๊ะ 5 คิดเงินเกินที่สั่ง: ลาเต้ สั่ง 1 แก้ว คิดเงิน 2 แก้ว บิล R01A-000124, R02A-000031 ถ้าเก็บเงินเกินจริงต้องคืนเงินลูกค้า',
  );
});

it('เงินออกแสดงเป็นยอดติดลบ และเหตุผลใหม่ที่ไม่รู้จักยังแสดงได้', () => {
  const after = { amountSatang: 200, reason: 'added_later', note: null, afterCount: false };
  expect(describeEntry(entry({ action: 'cash.pay_out', after }))).toMatchObject({
    what: 'เงินออก: อื่น ๆ',
    amountSatang: -200,
  });
  expect(describeEntry(entry({ action: 'cash.pay_in', after })).amountSatang).toBe(200);
});

it('เรื่องที่แอปรุ่นนี้ไม่รู้จัก หรือข้อมูลไม่ครบ ยังแสดงได้', () => {
  expect(describeEntry(entry({ action: 'loan.create' })).what).toBe('เรื่องอื่น (loan.create)');
  expect(describeEntry(entry({ action: 'constructor' })).what).toBe('เรื่องอื่น (constructor)');
  expect(describeEntry(entry({ action: 'held_bill.discard' })).amountSatang).toBeUndefined();
});

it('บอกเวลาที่ได้รับเมื่อห่างจากเวลาที่เกิดเกิน 5 นาที ทั้งส่งช้าและนาฬิกาเดินเร็ว', () => {
  const at = (receivedAt: string) => describeEntry(entry({ receivedAt })).receivedAt;
  expect(at('2026-12-24T09:05:00.000Z')).toBeNull();
  expect(at('2026-12-24T09:05:00.001Z')).toBe('2026-12-24T09:05:00.001Z');
  expect(at('2026-12-24T08:00:00.000Z')).toBe('2026-12-24T08:00:00.000Z');
});

it('วันนี้และเมื่อวานเป็นไปตามเวลาไทย', () => {
  const now = Date.parse('2026-12-31T17:30:00.000Z');
  expect(dayText(0, now)).toBe('2027-01-01');
  expect(dayText(1, now)).toBe('2026-12-31');
});
