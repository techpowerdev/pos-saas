import { expect, it } from 'vitest';
import { idCardNameSchema, isSameIdCardName } from './id-card-name.ts';

it.each([
  ['สมมติ ตัวอย่าง', 'สมมติ ตัวอย่าง', true],
  ['นายสมมติ  ตัวอย่าง', 'สมมติ ตัวอย่าง', true],
  ['นางสาว สมมติ ตัวอย่าง', 'น.ส.สมมติ ตัวอย่าง', true],
  ['นางฟ้า ตัวอย่าง', 'นางสาวนางฟ้า ตัวอย่าง', true],
  ['MR. Sommot Tuayang', 'Sommot Tuayang', true],
  ['สมมติ\u200b ตัวอย่าง', 'สมมติ ตัวอย่าง', true],
  ['สมมติ ตัวอย่าง', 'สมมุติ ตัวอย่าง', false],
  ['สมมติ ตัวอย่าง', 'สมมติ', false],
  ['Mrsa Tuayang', 'a Tuayang', false],
  ['นาย', 'นาง', false],
  ['', '', false],
])('เทียบ %j กับ %j', (a, b, same) => {
  expect(isSameIdCardName(a, b)).toBe(same);
  expect(isSameIdCardName(b, a)).toBe(same);
});

it.each(['', 'สมมติ', 'นาย สมมติ', 'น.ส. สมมติ'])('ไม่รับ %j เพราะไม่ครบชื่อและนามสกุล', (name) => {
  expect(idCardNameSchema.safeParse(name).success).toBe(false);
});
it('รับชื่อและนามสกุล', () => {
  expect(idCardNameSchema.parse(' นายสมมติ ตัวอย่าง ')).toBe('นายสมมติ ตัวอย่าง');
});
