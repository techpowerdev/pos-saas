import { describe, expect, it } from 'vitest';
import { createHoldGuard, createKeyReader, type KeyPress, scanCharacter } from './scan.ts';

const press = (key: string, code = '', shiftKey = false): KeyPress => ({ key, code, shiftKey });

type Options = { end?: string; inField?: boolean; at?: number; slow?: Record<number, number> };

/** กดทีละตัวห่างกัน `gap` มิลลิวินาที ยกเว้นตัวที่ระบุใน `slow` แล้วจบด้วยปุ่ม `end` */
function type(text: string, gap: number, options: Options = {}, reader = createKeyReader()) {
  const { end = 'Enter', inField = true, at = 1000, slow = {} } = options;
  let time = at;
  for (const [index, character] of [...text].entries()) {
    time += slow[index] ?? gap;
    reader.press(press(character), time, inField);
  }
  return reader.press(press(end), time + gap, inField);
}
const water = '8850000000013';

describe('แยกเครื่องสแกนออกจากคนในช่องพิมพ์', () => {
  it.each([5, 20, 50])('ห่างกัน %i มิลลิวินาทีคือเครื่องสแกน', (gap) => {
    expect(type(water, gap)).toEqual({ code: water });
  });

  it('จบด้วย Tab ได้', () => {
    expect(type(water, 10, { end: 'Tab' })).toEqual({ code: water });
  });

  it.each([
    ['คนพิมพ์', water, 80],
    ['สั้นเกินไป', '123', 10],
  ])('%s ไม่ใช่การสแกน', (_name, text, gap) => {
    expect(type(text, gap)).toBeNull();
  });

  it('คนพิมพ์ค้างไว้แล้วสแกนต่อ ได้เฉพาะรหัสที่สแกน', () => {
    const reader = createKeyReader();
    reader.press(press('น'), 0, true);
    reader.press(press('1'), 900, true);
    expect(type(water, 10, {}, reader)).toEqual({ code: water });
  });

  it.each([80, 350, 900])('รหัสขาดช่วงกลางทาง %i มิลลิวินาที ไม่เดาจากส่วนท้าย', (gap) => {
    expect(type(water, 10, { slow: { 7: gap } })).toBe('incomplete');
  });

  it('สแกนสองครั้งติดกันได้สองรหัส', () => {
    const reader = createKeyReader();
    expect(type('11112222', 10, {}, reader)).toEqual({ code: '11112222' });
    expect(type('33334444', 10, { at: 1100 }, reader)).toEqual({ code: '33334444' });
  });

  it('ปุ่มอื่นคั่นกลางทำให้เริ่มใหม่', () => {
    const reader = createKeyReader();
    reader.press(press('9'), 0, true);
    reader.press(press('ArrowLeft'), 5, true);
    expect(type('1234', 5, { at: 5 }, reader)).toEqual({ code: '1234' });
  });
});

describe('สแกนขณะไม่ได้อยู่ในช่องพิมพ์', () => {
  it.each([10, 80, 300])('เครื่องสแกนที่ส่งห่างกัน %i มิลลิวินาทียังอ่านได้', (gap) => {
    expect(type(water, gap, { inField: false })).toEqual({ code: water });
  });

  it.each([
    ['ขาดช่วงนาน', water, { 7: 500 }],
    ['สั้นเกินไป', '123', {}],
  ])('%s ต้องสแกนใหม่ และ Enter ไม่กดปุ่มที่โฟกัส', (_name, text, slow) => {
    expect(type(text, 10, { inField: false, slow })).toBe('incomplete');
  });

  it.each(['Tab', 'Enter'])('คนกดเว้นวรรคที่ปุ่มแล้วกด %s ไม่ใช่การสแกน', (key) => {
    const reader = createKeyReader();
    for (const time of [0, 200, 400]) reader.press(press(' ', 'Space'), time, false);
    expect(reader.press(press(key), 600, false)).toBeNull();
    reader.press(press(' ', 'Space'), 1000, false);
    expect(type(water, 10, { inField: false, at: 1400 }, reader)).toEqual({ code: water });
  });

  it('Enter ที่เกินมาหลังสแกนไม่กดปุ่ม แต่ Enter ของคนยังกดได้', () => {
    const reader = createKeyReader();
    expect(type(water, 10, { inField: false }, reader)).toEqual({ code: water });
    expect(reader.press(press('Enter'), 1150, false)).toBe('ignore');
    expect(reader.press(press('Enter'), 3000, false)).toBeNull();
  });
});

describe('อ่านจากตำแหน่งปุ่ม', () => {
  it.each([
    ['เลขบนแป้นไทย', press('ๅ', 'Digit1'), '1'],
    ['เลขบนแป้นไทยที่ได้เครื่องหมาย', press('/', 'Digit2'), '2'],
    ['แป้นตัวเลข', press('5', 'Numpad5'), '5'],
    ['อักษรบนแป้นไทย', press('ฤ', 'KeyA', true), 'A'],
    ['อักษรเล็กบนแป้นไทย', press('ฟ', 'KeyA'), 'a'],
    ['ขีดบนแป้นไทย', press('ข', 'Minus'), '-'],
    ['เครื่องหมายบนแป้นอังกฤษ', press('$', 'Digit4', true), '$'],
    ['ไม่บอกตำแหน่งปุ่ม', press('7'), '7'],
    ['ปุ่มควบคุม', press('ArrowLeft', 'ArrowLeft'), null],
  ])('%s', (_name, key, expected) => {
    expect(scanCharacter(key)).toBe(expected);
  });
});

describe('กล้อง', () => {
  it('ถือค้างไว้นับครั้งเดียว เอาออกแล้วสแกนใหม่จึงนับอีก', () => {
    const next = createHoldGuard();
    expect(next(['A'], 0, 'normal')).toBe('A');
    for (let time = 150; time < 5000; time += 150) expect(next(['A'], time, 'normal')).toBeNull();
    expect(next([], 5100, 'normal')).toBeNull();
    expect(next(['A'], 5400, 'normal')).toBeNull();
    expect(next(['A'], 7000, 'normal')).toBe('A');
  });

  it('หลายรหัสในภาพเดียวได้ทีละรหัส ไม่ซ้ำและไม่ตกหล่น', () => {
    const next = createHoldGuard();
    expect(next(['A', 'B', 'B'], 0, 'normal')).toBe('A');
    expect(next(['A', 'B', 'B'], 150, 'normal')).toBe('B');
    expect(next(['A', 'B', 'B'], 300, 'normal')).toBeNull();
  });

  it('มีหน้าต่างเปิดอยู่ รอให้ของเดิมออกจากภาพก่อนจึงรับรหัสอื่น', () => {
    const next = createHoldGuard();
    expect(next(['A', 'B'], 0, 'normal')).toBe('A');
    expect(next(['A', 'B'], 150, 'after-current')).toBeNull();
    expect(next(['B'], 300, 'after-current')).toBeNull();
    expect(next(['B'], 1700, 'after-current')).toBe('B');
  });

  it('พักอยู่ไม่รับรหัสใหม่ และได้รหัสนั้นเมื่อเลิกพัก', () => {
    const next = createHoldGuard();
    expect(next(['A', 'B'], 0, 'normal')).toBe('A');
    expect(next(['B'], 3000, 'paused')).toBeNull();
    expect(next(['B'], 3150, 'normal')).toBe('B');
  });
});
