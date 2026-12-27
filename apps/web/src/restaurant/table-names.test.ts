import { MAX_TABLES } from '@pos/core';
import { expect, it } from 'vitest';
import { nextTableNumber, tableNames } from './table-names.ts';

const names = (prefix: string, first = '', last = '') => tableNames({ prefix, first, last });

it('สร้างชื่อเป็นช่วง โต๊ะเดียว หรือชื่อที่ไม่มีเลข', () => {
  expect(names('โต๊ะ', '9', '11')).toEqual(['โต๊ะ 9', 'โต๊ะ 10', 'โต๊ะ 11']);
  expect(names(' A ', '3')).toEqual(['A 3']);
  expect(names('', '1', '2')).toEqual(['1', '2']);
  expect(names('บาร์')).toEqual(['บาร์']);
  expect(names('โต๊ะ', '1', String(MAX_TABLES))).toHaveLength(MAX_TABLES);
});

it('ช่วงที่ใช้ไม่ได้บอกวิธีแก้', () => {
  expect(names(' ')).toBe('ใส่ชื่อหรือเลขโต๊ะ');
  expect(names('โต๊ะ', '', '5')).toBe('ใส่เลขแรกด้วย');
  expect(names('โต๊ะ', '5', '4')).toBe('เลขสุดท้ายต้องไม่น้อยกว่าเลขแรก');
  expect(names('โต๊ะ', '1', String(MAX_TABLES + 1))).toContain('ไม่เกิน');
});

it('เสนอเลขถัดไปของคำนำหน้าเดียวกัน', () => {
  expect(nextTableNumber('โต๊ะ', [])).toBe(1);
  expect(nextTableNumber('โต๊ะ', ['โต๊ะ 2', 'โต๊ะ 12', 'บาร์ 40', 'โต๊ะ VIP', 'โต๊ะ'])).toBe(13);
  expect(nextTableNumber('โต๊ะ', ['โต๊ะ1', 'โต๊ะ  2', 'โต๊ะ 1 9'])).toBe(3);
});
