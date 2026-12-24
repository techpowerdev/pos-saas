import type { ModifierGroupValues } from '@pos/core';
import { describe, expect, it } from 'vitest';
import {
  checkGroup,
  defaultIdOf,
  groupConflicts,
  groupDraftOf,
  mergeGroups,
  newGroupDraft,
} from './modifier-draft.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const modifier = (n: number, priceSatang: number, isDefault = false) => ({
  id: id(n),
  name: `ตัวเลือก ${n}`,
  priceSatang,
  isDefault,
  isAvailable: true,
});
const [small, middle, large] = [modifier(1, 0, true), modifier(2, 500), modifier(3, 1000)];
const base: ModifierGroupValues = {
  name: 'ขนาด',
  minSelect: 1,
  maxSelect: 1,
  modifiers: [small, middle, large],
};
const change = (values: Partial<ModifierGroupValues>) => ({ ...base, ...values });
const idsOf = (group: ModifierGroupValues) => group.modifiers.map((item) => item.id);

describe('ช่องกรอกกับค่าที่ส่ง', () => {
  it('แปลงไปกลับได้ค่าเดิม', () => {
    expect(checkGroup(groupDraftOf(base))).toEqual({ values: base });
  });

  it('ไม่นับแถวที่ยังไม่ได้กรอก ราคาว่างคือ 0 และค่าตั้งต้นที่หายไปเป็นตัวแรก', () => {
    const draft = { ...newGroupDraft(), name: ' หวาน ', required: true, defaultId: id(9) };
    const [first, second] = draft.modifiers;
    if (!first || !second) throw new Error('ไม่มีแถว');
    second.name = 'น้อย';
    expect(defaultIdOf(draft)).toBe(second.id);
    expect(checkGroup(draft).values).toEqual({
      name: 'หวาน',
      minSelect: 1,
      maxSelect: 1,
      modifiers: [
        { id: second.id, name: 'น้อย', priceSatang: 0, isDefault: true, isAvailable: true },
      ],
    });
  });

  it('ล้างช่องของตัวที่บันทึกแล้วไม่ใช่การเอาออก', () => {
    const draft = groupDraftOf(base);
    draft.modifiers = draft.modifiers.map((item) =>
      item.id === id(2) ? { ...item, name: '', price: '' } : item,
    );
    expect(checkGroup(draft).errors?.names).toEqual({ [id(2)]: 'กรุณาใส่ชื่อตัวเลือก' });
  });

  it('บอกช่องที่ผิดตามตัวเลือก', () => {
    const draft = groupDraftOf(base);
    draft.name = '';
    draft.modifiers = [
      { id: id(1), name: '', price: '10', isAvailable: true, isNew: true },
      { id: id(2), name: 'ก', price: '-1', isAvailable: true, isNew: true },
    ];
    expect(checkGroup(draft).errors).toMatchObject({
      name: 'กรุณาใส่ชื่อกลุ่ม',
      names: { [id(1)]: 'กรุณาใส่ชื่อตัวเลือก' },
      prices: { [id(2)]: expect.any(String) },
    });
    expect(checkGroup(newGroupDraft()).errors?.modifiers).toContain('อย่างน้อยหนึ่งตัว');
  });
});

describe('มีคนแก้พร้อมกัน', () => {
  it('รวมทีละช่องของแต่ละตัวเลือก', () => {
    const mine = change({ modifiers: [small, { ...middle, priceSatang: 700 }, large] });
    const latest = change({
      name: 'ขนาดแก้ว',
      modifiers: [small, { ...middle, name: 'กลาง' }, { ...large, priceSatang: 1200 }],
    });
    expect(mergeGroups(base, mine, latest)).toEqual(
      change({
        name: 'ขนาดแก้ว',
        modifiers: [
          small,
          { ...middle, name: 'กลาง', priceSatang: 700 },
          { ...large, priceSatang: 1200 },
        ],
      }),
    );
    expect(mergeGroups(null, mine, latest)).toEqual(mine);
  });

  it('ตัวที่เพิ่มจากทั้งสองฝ่ายอยู่ครบ ตัวที่เอาออกหายไป เว้นแต่อีกฝ่ายแก้ไว้', () => {
    const [added, other] = [modifier(4, 1), modifier(5, 2)];
    const mine = change({ modifiers: [small, { ...middle, priceSatang: 1 }, added] });
    const latest = change({ modifiers: [small, large, other] });
    expect(idsOf(mergeGroups(base, mine, latest))).toEqual([1, 5, 2, 4].map(id));
  });

  it('ย้ายค่าตั้งต้นหรือปิดต้องเลือก ไม่ทำให้ตัวที่อีกคนเอาออกกลับมา', () => {
    const latest = change({ modifiers: [{ ...middle, isDefault: true }, large] });
    const moved = change({
      modifiers: [{ ...small, isDefault: false }, middle, { ...large, isDefault: true }],
    });
    const merged = mergeGroups(base, moved, latest);
    expect(idsOf(merged)).toEqual([2, 3].map(id));
    expect(merged.modifiers.find(({ isDefault }) => isDefault)?.id).toBe(id(3));
    const optional = change({
      minSelect: 0,
      modifiers: [{ ...small, isDefault: false }, middle, large],
    });
    expect(idsOf(mergeGroups(base, optional, latest))).toEqual([2, 3].map(id));
    expect(groupConflicts(base, moved, latest)).toContainEqual({
      key: id(1),
      label: 'ตัวเลือก 1',
      mine: null,
      latest: 'ไม่มี',
    });
  });

  it('ตัวที่ฉันตั้งเป็นค่าตั้งต้นถูกเอาออก ใช้ค่าตั้งต้นล่าสุดก่อนตัวแรก', () => {
    const moved = change({
      modifiers: [{ ...small, isDefault: false }, { ...middle, isDefault: true }, large],
    });
    const latest = change({
      modifiers: [
        { ...small, isDefault: false },
        { ...large, isDefault: true },
      ],
    });
    expect(mergeGroups(base, moved, latest).modifiers).toEqual(latest.modifiers);
  });

  it('ลำดับและค่าตั้งต้นเป็นของฝ่ายที่แก้ และมีค่าตั้งต้นหนึ่งตัวเสมอ', () => {
    const mine = change({ modifiers: [large, small, middle] });
    const latest = change({
      modifiers: [{ ...small, isDefault: false }, { ...middle, isDefault: true }, large],
    });
    const merged = mergeGroups(base, mine, latest);
    expect(idsOf(merged)).toEqual([3, 1, 2].map(id));
    expect(merged.modifiers.find(({ isDefault }) => isDefault)?.id).toBe(id(2));

    const without = change({ modifiers: [{ ...middle, isDefault: true }, large] });
    const optional = change({ minSelect: 0, modifiers: [{ ...small, isDefault: false }, middle] });
    expect(mergeGroups(base, without, change({ name: 'ก' })).modifiers).toEqual(without.modifiers);
    expect(mergeGroups(base, optional, latest).modifiers.some((item) => item.isDefault)).toBe(
      false,
    );
  });

  it('แสดงเฉพาะสิ่งที่ต่างจากค่าล่าสุด', () => {
    const mine = change({ maxSelect: 20 });
    const latest = change({ modifiers: [small, middle] });
    expect(groupConflicts(base, mine, latest)).toMatchObject([
      { label: 'จำนวนที่เลือกได้', mine: 'หลายอย่าง', latest: 'อย่างเดียว' },
      { label: 'ลำดับ', mine: null },
      { label: 'ตัวเลือก 3', mine: null, latest: 'ไม่มี' },
    ]);
  });
});
