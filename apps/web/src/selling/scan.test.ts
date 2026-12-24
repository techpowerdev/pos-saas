import { describe, expect, it } from 'vitest';
import { createHoldGuard, createKeyReader, type KeyPress, scanCharacter } from './scan.ts';

const press = (key: string, code = '', shiftKey = false): KeyPress => ({ key, code, shiftKey });

/** พิมพ์ทีละตัวห่างกัน `gap` มิลลิวินาที แล้วจบด้วยปุ่ม `end` */
function type(text: string, gap: number, end = 'Enter', reader = createKeyReader()) {
  let time = 1000;
  for (const character of text) {
    reader.press(press(character), time);
    time += gap;
  }
  return reader.press(press(end), time);
}

describe('แยกเครื่องสแกนออกจากคน', () => {
  it.each([5, 20, 50])('ห่างกัน %i มิลลิวินาทีคือเครื่องสแกน', (gap) => {
    expect(type('8850000000013', gap)).toBe('8850000000013');
  });

  it('จบด้วย Tab ได้', () => {
    expect(type('8850000000013', 10, 'Tab')).toBe('8850000000013');
  });

  it.each([
    ['คนพิมพ์', '8850000000013', 80],
    ['สั้นเกินไป', '123', 10],
  ])('%s ไม่ใช่การสแกน', (_name, text, gap) => {
    expect(type(text, gap)).toBeNull();
  });

  it('คนพิมพ์ค้างไว้แล้วสแกนต่อ ได้เฉพาะรหัสที่สแกน', () => {
    const reader = createKeyReader();
    reader.press(press('น'), 0);
    reader.press(press('1'), 400);
    expect(type('8850000000013', 10, 'Enter', reader)).toBe('8850000000013');
  });

  it('สแกนสองครั้งติดกันได้สองรหัส', () => {
    const reader = createKeyReader();
    expect(type('11112222', 10, 'Enter', reader)).toBe('11112222');
    expect(type('33334444', 10, 'Enter', reader)).toBe('33334444');
  });

  it('ปุ่มอื่นคั่นกลางทำให้เริ่มใหม่', () => {
    const reader = createKeyReader();
    reader.press(press('9'), 0);
    reader.press(press('ArrowLeft'), 5);
    expect(type('1234', 5, 'Enter', reader)).toBe('1234');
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
    const guard = createHoldGuard();
    expect(guard(['A'], 0)).toEqual(['A']);
    for (let time = 150; time < 5000; time += 150) expect(guard(['A'], time)).toEqual([]);
    expect(guard([], 5100)).toEqual([]);
    expect(guard(['A'], 5400)).toEqual([]);
    expect(guard(['A'], 7000)).toEqual(['A']);
  });

  it('เปลี่ยนเป็นสินค้าอื่นนับทันที และรหัสซ้ำในภาพเดียวนับครั้งเดียว', () => {
    const guard = createHoldGuard();
    guard(['A'], 0);
    expect(guard(['A', 'B', 'B'], 100)).toEqual(['B']);
  });
});
