import { expect, it } from 'vitest';
import { dialText, groupedCode, needsCheck, noticeText } from './recovery-text.ts';

it('แสดงเบอร์และเลขคำขอให้อ่านง่าย', () => {
  expect(dialText('+66800000000')).toBe('0800000000');
  expect(groupedCode('48217730')).toBe('4821 7730');
});

it('ให้ตรวจเครื่องที่จับคู่ตั้งแต่ 30 วันก่อนเปิดคำขอ', () => {
  const openedAt = '2026-12-31T00:00:00.000Z';
  expect(needsCheck({ enrolledAt: '2026-12-01T00:00:00.000Z' }, openedAt)).toBe(true);
  expect(needsCheck({ enrolledAt: '2026-11-30T23:59:59.000Z' }, openedAt)).toBe(false);
  expect(needsCheck(null, openedAt)).toBe(false);
});

it('บอกว่าร้านยังไม่ย้ายจนกว่าจะอนุมัติ', () => {
  const notice = {
    id: '00000000-0000-4000-8000-000000000001',
    newPhoneEnd: '0000',
    openedAt: '2026-12-26T00:00:00.000Z',
    canObject: true,
  };
  expect(noticeText({ ...notice, status: 'review', effectiveAt: null })).toContain('ยังไม่ย้าย');
  const effectiveAt = '2027-01-02T03:00:00.000Z';
  expect(noticeText({ ...notice, status: 'waiting', effectiveAt })).toContain('2 ม.ค. 2570');
});
