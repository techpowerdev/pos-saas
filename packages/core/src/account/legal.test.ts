import { expect, it } from 'vitest';
import { effectiveOnProblem, publishLegalSchema } from './legal.ts';

const values = {
  lastEdition: 0,
  effectiveOn: '2027-01-01',
  terms: 'ข้อตกลงสมมติ',
  dataProcessing: 'การประมวลผลสมมติ',
  privacy: 'นโยบายสมมติ',
};
const messageOf = (change: object) =>
  publishLegalSchema.safeParse({ ...values, ...change }).error?.issues[0]?.message;

it('รับข้อความที่ครบ และใช้ตัวขึ้นบรรทัดแบบเดียว', () => {
  const { terms } = publishLegalSchema.parse({ ...values, terms: ' หนึ่ง\r\nสอง\rสาม\n' });
  expect(terms).toBe('หนึ่ง\nสอง\nสาม');
});

it.each(['terms', 'dataProcessing', 'privacy'])('ไม่รับ %s ที่ยังไม่เสร็จ', (name) => {
  expect(messageOf({ [name]: ' \n ' })).toBe('กรุณาใส่ข้อความ');
  expect(messageOf({ [name]: 'ติดต่อ 【อีเมล】' })).toContain('ค้างอยู่');
  expect(messageOf({ [name]: 'ฉบับร่าง ห้ามใช้' })).toContain('ค้างอยู่');
  expect(messageOf({ [name]: 'ก'.repeat(60_001) })).toBe('ข้อความยาวเกินไป');
  expect(messageOf({ [name]: 'ก\0ข' })).toBe('มีอักขระที่ใช้ไม่ได้');
});

it('ไม่รับวันที่ที่ไม่มีจริง', () => {
  expect(messageOf({ effectiveOn: '2027-02-30' })).toBe('เลือกวันที่');
});

it('ไม่รับอักขระไม่สมบูรณ์ ที่ทำให้ตรวจลายนิ้วมือซ้ำไม่ได้ แต่รับอักขระคู่ที่ครบ', () => {
  expect(messageOf({ terms: 'ก\ud800ข' })).toBe('มีอักขระที่ใช้ไม่ได้');
  expect(messageOf({ terms: 'ก😀ข' })).toBeUndefined();
});

it.each([
  ['2026-12-25', false],
  ['2026-12-26', true],
  ['2027-12-26', true],
  ['2027-12-27', false],
  ['2569-12-26', false],
])('วันเริ่มใช้ %s เมื่อวันนี้คือ 2026-12-26', (effectiveOn, isValid) => {
  expect(effectiveOnProblem(effectiveOn, '2026-12-26') === null).toBe(isValid);
});
