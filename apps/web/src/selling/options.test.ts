import { describe, expect, it } from 'vitest';
import type { Modifier, ModifierGroup } from './catalog.ts';
import {
  defaultPicks,
  missingGroups,
  pickedModifiers,
  soldOutGroups,
  togglePick,
} from './options.ts';

const base = { rev: 1, archivedAt: null, sortOrder: 0 };
const group = (
  id: string,
  [minSelect, maxSelect]: [number, number],
  items: [string, Partial<Modifier>?][],
): ModifierGroup => ({
  ...base,
  id,
  name: id,
  minSelect,
  maxSelect,
  modifiers: items.map(([name, change]) => ({
    ...base,
    id: name,
    groupId: id,
    name,
    priceSatang: 0,
    isAvailable: true,
    isDefault: false,
    ...change,
  })),
});
const size = group(
  'ขนาด',
  [1, 1],
  [
    ['ปกติ', { isDefault: true }],
    ['ใหญ่', { priceSatang: 1000 }],
  ],
);
const extra = group('เพิ่มเติม', [0, 20], [['ช็อต'], ['ไข่มุก']]);
const straw = group('หลอด', [0, 1], [['กระดาษ'], ['ไม่รับ']]);

describe('เลือกตัวเลือก', () => {
  it('เปิดมาเลือกค่าตั้งต้นไว้ให้', () => {
    expect([...defaultPicks([size, extra, straw])]).toEqual(['ปกติ']);
  });

  it('ค่าตั้งต้นหมด ไม่เลือกตัวอื่นแทน และบอกว่าขาดกลุ่มไหน', () => {
    const milk = group('นม', [1, 1], [['นมสด', { isDefault: true, isAvailable: false }], ['นมถั่ว']]);
    const picked = defaultPicks([size, milk]);
    expect(missingGroups([size, milk], picked)).toEqual([milk]);
    expect(soldOutGroups([size, milk])).toEqual([]);
    expect(missingGroups([size, milk], togglePick(milk, picked, 'นมถั่ว'))).toEqual([]);
  });

  it('กลุ่มที่ต้องเลือกหมดทุกตัว ส่วนกลุ่มที่ไม่บังคับหมดก็ขายได้', () => {
    const filling = group('ไส้', [1, 1], [['ครีม', { isDefault: true, isAvailable: false }]]);
    const topping = group('ท็อปปิง', [0, 20], [['วิป', { isAvailable: false }]]);
    expect(soldOutGroups([size, filling, topping])).toEqual([filling]);
  });

  it('กลุ่มที่ต้องเลือกหนึ่งอย่าง แตะตัวใหม่คือเปลี่ยน แตะตัวเดิมไม่เอาออก', () => {
    const large = togglePick(size, new Set(['ปกติ', 'ไข่มุก']), 'ใหญ่');
    expect([...large].sort()).toEqual(['ใหญ่', 'ไข่มุก'].sort());
    expect(togglePick(size, large, 'ใหญ่')).toEqual(large);
  });

  it('กลุ่มที่ไม่บังคับและเลือกได้อย่างเดียว แตะซ้ำเพื่อเอาออก', () => {
    const paper = togglePick(straw, new Set(), 'กระดาษ');
    expect([...togglePick(straw, paper, 'ไม่รับ')]).toEqual(['ไม่รับ']);
    expect([...togglePick(straw, paper, 'กระดาษ')]).toEqual([]);
  });

  it('เลือกหลายอย่างไม่เกินที่กลุ่มกำหนด และได้ลำดับตามจอไม่ว่าแตะตัวไหนก่อน', () => {
    const both = togglePick(extra, togglePick(extra, new Set(), 'ไข่มุก'), 'ช็อต');
    expect(pickedModifiers([size, extra], both).map(({ name }) => name)).toEqual(['ช็อต', 'ไข่มุก']);
    const oneOfTwo = { ...extra, maxSelect: 2, modifiers: [...extra.modifiers, ...size.modifiers] };
    expect(togglePick(oneOfTwo, both, 'ใหญ่')).toBe(both);
  });
});
