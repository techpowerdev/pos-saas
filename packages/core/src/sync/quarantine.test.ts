import { expect, it } from 'vitest';
import { resolveQuarantineSchema, waivedCodes } from './quarantine.ts';

it('รับเรื่องหนึ่งข้ามเรื่องนั้นและเรื่องที่ตรวจก่อน ไม่ข้ามเรื่องที่ตรวจทีหลัง', () => {
  expect(waivedCodes('device_revoked')).toEqual(['device_revoked']);
  expect(waivedCodes('wrong_document_no')).toEqual(['device_revoked', 'wrong_document_no']);
  expect(waivedCodes('wrong_time')).toEqual(['device_revoked', 'wrong_document_no', 'wrong_time']);
  expect(waivedCodes('vat_rate_mismatch')).toEqual([
    'device_revoked',
    'wrong_document_no',
    'wrong_time',
    'vat_rate_mismatch',
  ]);
  expect(waivedCodes('approval_required')).toContain('wrong_time');
  expect(waivedCodes('ticket_already_paid')).toContain('vat_rate_mismatch');
  expect(waivedCodes('vat_rate_mismatch')).not.toContain('ticket_already_paid');
  for (const code of [
    'refund_not_supported',
    'refund_exceeds_order',
    'already_exists',
    'money_mismatch',
    'added_later',
    '',
  ]) {
    expect(waivedCodes(code)).toEqual([]);
  }
});

it('เหตุผลอื่นต้องมีข้อความ', () => {
  const dismiss = (reason: string, note?: string) =>
    resolveQuarantineSchema.safeParse({ action: 'dismiss', reason, note }).success;
  expect(dismiss('sold_again')).toBe(true);
  expect(dismiss('other')).toBe(false);
  expect(dismiss('other', '  ')).toBe(false);
  expect(dismiss('other', 'ลองระบบ')).toBe(true);
  expect(dismiss('other', 'ลอง\0ระบบ')).toBe(false);
  expect(dismiss('other', 'ลอง\ud800')).toBe(false);
  expect(dismiss('other', 'ลอง 🙂')).toBe(true);
  expect(dismiss('added_later', 'ลองระบบ')).toBe(false);
});
