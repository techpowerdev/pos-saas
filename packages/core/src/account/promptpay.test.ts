import { expect, it } from 'vitest';
import { promptpayIdSchema, readPromptpay, shopPromptpaySchema } from './promptpay.ts';

it('รับเบอร์มือถือและเลข 13 หลักที่พิมพ์แบบใดก็ได้', () => {
  for (const text of ['0812345678', '081-234-5678', ' 081 234 5678 ', '+66812345678']) {
    expect(promptpayIdSchema.parse(text), text).toBe('0812345678');
  }
  expect(promptpayIdSchema.parse('0-0000-00000-00-1')).toBe('0000000000001');
});

it('ไม่รับเลขผิดรูปแบบ', () => {
  const wrong = ['', '081234567', '08123456789', '0212345678', '0000000000002', '๐๘๑๒๓๔๕๖๗๘'];
  for (const text of [...wrong, '123456789012345']) {
    expect(promptpayIdSchema.safeParse(text).success, text).toBe(false);
  }
});

it('ต้องมีชื่อบัญชี', () => {
  const promptpay = { id: '0812345678', accountName: ' ' };
  expect(shopPromptpaySchema.safeParse({ promptpay }).success).toBe(false);
  expect(shopPromptpaySchema.safeParse({}).success).toBe(false);
  expect(shopPromptpaySchema.parse({ promptpay: null })).toEqual({ promptpay: null });
});

it('ค่าในข้อมูลร้านที่ใช้ไม่ได้ถือว่ายังไม่ตั้ง', () => {
  const saved = { id: '0812345678', account_name: 'ร้านสมมติ' };
  expect(readPromptpay({ discount_cap_bp: 500, promptpay: saved })).toEqual({
    id: '0812345678',
    accountName: 'ร้านสมมติ',
  });
  const broken = [null, 'x', { ...saved, id: '0812' }, { ...saved, account_name: '' }];
  for (const promptpay of broken) expect(readPromptpay({ promptpay })).toBeNull();
  expect(readPromptpay({})).toBeNull();
  expect(readPromptpay(null)).toBeNull();
});
