import { expect, it } from 'vitest';
import {
  auditAppendSchema,
  auditQuerySchema,
  deviceProfileSchema,
  updateShopSettingsSchema,
} from './index.ts';

const id = '00000000-0000-4000-8000-000000000001';
const accepts = (query: object) => auditQuerySchema.safeParse(query).success;
const daysAgo = (days: number) =>
  new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

it('ดูประวัติได้ช่วงละไม่เกิน 92 วัน', () => {
  expect(accepts({ from: '2026-01-01', to: '2026-01-01' })).toBe(true);
  expect(accepts({ from: '2026-01-01', to: '2026-04-02' })).toBe(true);
  expect(accepts({ from: '2026-01-01', to: '2026-04-03' })).toBe(false);
  expect(accepts({ from: '2026-01-02', to: '2026-01-01' })).toBe(false);
  expect(accepts({ from: daysAgo(30) })).toBe(true);
  expect(accepts({ from: daysAgo(100) })).toBe(false);
  expect(accepts({ from: '0000-01-01', to: '0000-01-01' })).toBe(false);
  for (const from of [undefined, '', '2026-02-30', '01/01/2026']) {
    expect(accepts({ from }), String(from)).toBe(false);
  }
});

it('เครื่องส่งประวัติได้เฉพาะเรื่องที่ไม่มีเอกสาร', () => {
  const discard = { action: 'held_bill.discard', staffId: id, itemCount: 2, totalSatang: 8500 };
  expect(auditAppendSchema.safeParse(discard).success).toBe(true);
  for (const action of ['staff.update', 'order.discount', 'shop.update_settings', '']) {
    expect(auditAppendSchema.safeParse({ ...discard, action }).success, action).toBe(false);
  }
  expect(auditAppendSchema.safeParse({ ...discard, approvedBy: id }).success).toBe(false);
});

it('ประวัติยกเลิกของที่สั่งเข้าโต๊ะต้องมีโต๊ะ เหตุผล และสิ่งที่ยกเลิก', () => {
  const common = { staffId: id, tableName: 'โต๊ะ 5', reason: 'wrong_order', totalSatang: 0 };
  const item = {
    ...common,
    action: 'ticket.cancel_item',
    itemName: 'ลาเต้',
    unitName: 'แก้ว',
    qtyMilli: 1000,
  };
  const whole = { ...common, action: 'ticket.cancel', itemCount: 3 };
  const accepted = (value: object) => auditAppendSchema.safeParse(value).success;
  expect([accepted(item), accepted(whole)]).toEqual([true, true]);
  for (const wrong of [
    { ...item, reason: 'other' },
    { ...item, tableName: '' },
    { ...item, qtyMilli: 0 },
    { ...item, itemCount: 1 },
    { ...whole, itemCount: 0 },
    { ...whole, totalSatang: -1 },
  ]) {
    expect(accepted(wrong), JSON.stringify(wrong)).toBe(false);
  }
});

it('ตั้งเพดานได้เฉพาะตัวเลือกที่มี', () => {
  const accepted = [0, 500, 1000, 2000, 1500, 10_000, -500, '1000', null].filter(
    (discountCapBp) => updateShopSettingsSchema.safeParse({ discountCapBp }).success,
  );
  expect(accepted).toEqual([0, 500, 1000, 2000]);
  expect(updateShopSettingsSchema.safeParse({ discountCapBp: 0, other: 1 }).success).toBe(false);
});

it('แก้ค่าร้านทีละช่องได้ แต่ต้องมีอย่างน้อยหนึ่งช่องและเป็นค่าที่มี', () => {
  const accepts = (change: object) => updateShopSettingsSchema.safeParse(change).success;
  expect(accepts({ businessType: 'retail' })).toBe(true);
  expect(accepts({ usesQueue: false })).toBe(true);
  expect(accepts({ businessType: 'cafe', usesQueue: true, discountCapBp: 0 })).toBe(true);
  for (const wrong of [
    {},
    { businessType: 'restaurant' },
    { businessType: '' },
    { usesQueue: null },
    { usesQueue: 'true' },
    { name: 'ชื่อใหม่' },
  ]) {
    expect(accepts(wrong), JSON.stringify(wrong)).toBe(false);
  }
});

it('ข้อมูลเข้าใช้ที่แอปรุ่นก่อนเก็บไว้ยังเปิดได้ และใช้เพดาน 10%', () => {
  const stored = {
    shop: { id, name: 'ร้าน', businessType: 'cafe' },
    register: { id, branchId: id, code: '01', name: 'จุด' },
    device: { id, label: 'ก' },
    staff: [],
  };
  expect(deviceProfileSchema.parse(stored).shop.discountCapBp).toBe(1000);
  const newer = { ...stored, shop: { ...stored.shop, discountCapBp: 0 } };
  expect(deviceProfileSchema.parse(newer).shop.discountCapBp).toBe(0);
  for (const discountCapBp of [null, 20_000, '500']) {
    const broken = { ...stored, shop: { ...stored.shop, discountCapBp } };
    expect(deviceProfileSchema.parse(broken).shop.discountCapBp).toBe(1000);
  }
});
