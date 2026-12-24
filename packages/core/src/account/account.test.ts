import { expect, it } from 'vitest';
import {
  createShopSchema,
  hashPin,
  isThaiTaxId,
  pinSchema,
  thaiMobileSchema,
  updateStaffSchema,
  verifyPin,
} from './index.ts';

it.each(['0812345678', '081-234-5678', '+66812345678', '66812345678', '081 234 5678'])(
  'เบอร์ %s เป็นเบอร์เดียวกัน',
  (text) => expect(thaiMobileSchema.parse(text)).toBe('+66812345678'),
);

it.each(['021234567', '081234567', '+14155550100', '08123456789', '', '๐๘๑๒๓๔๕๖๗๘'])(
  'ไม่รับเบอร์ %s',
  (text) => expect(thaiMobileSchema.safeParse(text).success).toBe(false),
);

it('เลขผู้เสียภาษีตรวจหลักสุดท้าย', () => {
  expect(isThaiTaxId('1234567890121')).toBe(true);
  expect(isThaiTaxId('1234567890122')).toBe(false);
  expect(isThaiTaxId('123456789012')).toBe(false);
});

it('ร้านที่จด VAT ต้องมีข้อมูลผู้เสียภาษีครบ', () => {
  const shop = { name: 'ร้าน', business_type: 'cafe', owner_name: 'ก', pin: '482915' };
  expect(createShopSchema.safeParse({ ...shop, vat: { registered: false } }).success).toBe(true);
  expect(createShopSchema.safeParse({ ...shop, vat: { registered: true } }).success).toBe(false);
});

it('PIN ต้องครบหลักตามบทบาทและไม่ใช่เลขที่เดาง่าย', () => {
  const ok = (role: 'owner' | 'cashier', pin: string) => pinSchema(role).safeParse(pin).success;
  expect(ok('owner', '482915')).toBe(true);
  expect(ok('cashier', '4829')).toBe(true);
  for (const pin of ['4829', '123456', '654321', '567890', '111111', '48291a', '000000']) {
    expect(ok('owner', pin), pin).toBe(false);
  }
  for (const pin of ['482915', '1234', '9876', '0000']) expect(ok('cashier', pin), pin).toBe(false);
});

it('ตรวจ PIN ตรงเฉพาะเลขเดิม และเลขเดียวกันได้ข้อความต่างกัน', async () => {
  const [first, second] = await Promise.all([hashPin('4829', 1000), hashPin('4829', 1000)]);
  expect(first).not.toBe(second);
  expect(first).not.toContain('4829$');
  expect(await verifyPin('4829', first)).toBe(true);
  expect(await verifyPin('4820', first)).toBe(false);
  for (const broken of ['', 'fixture', first.slice(0, -1), first.replace('1000', '0')]) {
    expect(await verifyPin('4829', broken), broken).toBe(false);
  }
});

it('แก้พนักงานต้องมีอย่างน้อยหนึ่งช่องที่รู้จัก', () => {
  expect(updateStaffSchema.safeParse({}).success).toBe(false);
  expect(updateStaffSchema.safeParse({ role: 'owner' }).success).toBe(false);
  expect(updateStaffSchema.safeParse({ name: 'ข' }).success).toBe(true);
});
