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
    {
      action: 'shop.update_settings',
      before: { discountCapBp: 1000 },
      after: { discountCapBp: 0 },
    },
    'เปลี่ยนส่วนลดที่คนขายให้เองได้ จาก 10% เป็น 0%',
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
  [{ action: 'device.revoke', before: { label: 'แท็บเล็ต' } }, 'ถอดเครื่อง แท็บเล็ต'],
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
