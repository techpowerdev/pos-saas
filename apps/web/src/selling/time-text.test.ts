import { expect, it } from 'vitest';
import { fromTimeInputs, saleTimeText, toTimeInputs } from './time-text.ts';

const MORNING = Date.parse('2026-12-24T01:02:00Z');

it('บอกวันและปีพุทธศักราชตามเวลาไทย', () => {
  expect(saleTimeText(MORNING)).toBe('พฤหัส 24 ธ.ค. 2569 เวลา 08:02 น.');
});

it('ช่องวันที่และเวลาเป็นเวลาไทย และบอกเมื่อใส่ไม่ครบ', () => {
  const night = Date.parse('2026-12-24T18:30:00Z');
  expect(toTimeInputs(night)).toEqual({ date: '2026-12-25', time: '01:30' });
  expect(fromTimeInputs('2026-12-25', '01:30')).toBe(night);
  expect(fromTimeInputs('', '01:30')).toBeNull();
  expect(fromTimeInputs('2026-12-25', '')).toBeNull();
});
