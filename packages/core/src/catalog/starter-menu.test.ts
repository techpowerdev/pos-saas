import { expect, it } from 'vitest';
import {
  createModifierGroupSchema,
  createProductMatcher,
  createProductSchema,
  productImportSchema,
  STARTER_MENU,
  STARTER_MODIFIER_GROUPS,
} from './index.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

it('เมนูตัวอย่างผ่านกฎเดียวกับสินค้าจริง และไม่มีชื่อซ้ำ', () => {
  const matcher = createProductMatcher();
  STARTER_MENU.forEach(({ name, priceSatang }, index) => {
    const product = createProductSchema.parse({ id: id(index), name, priceSatang });
    expect(product.name).toBe(name);
    expect(matcher.find(product), name).toBeUndefined();
    matcher.add(product);
  });
  expect(STARTER_MENU).toHaveLength(12);
});

it('กลุ่มตัวเลือกผ่านกฎเดียวกับที่ร้านสร้างเอง', () => {
  Object.values(STARTER_MODIFIER_GROUPS).forEach(({ name, minSelect, options }, index) => {
    const group = createModifierGroupSchema.safeParse({
      id: id(index),
      name,
      minSelect,
      maxSelect: 1,
      modifiers: options.map((option, position) => ({
        ...option,
        id: id(100 + position),
        isDefault: minSelect === 1 && position === 0,
        isAvailable: true,
      })),
    });
    expect(group.success, name).toBe(true);
  });
});

it('ตัวเลือกเพิ่มช็อตมีเฉพาะกาแฟเย็น และขนมไม่มีตัวเลือก', () => {
  const namesWith = (key: string) =>
    STARTER_MENU.filter(({ groups }) => groups.some((group) => group === key)).map(
      ({ name }) => name,
    );
  expect(namesWith('extra')).toEqual(['อเมริกาโน่เย็น', 'ลาเต้เย็น', 'คาปูชิโน่เย็น', 'มอคค่าเย็น']);
  expect(namesWith('size')).toEqual([
    ...namesWith('extra'),
    'ชาไทยเย็น',
    'ชาเขียวนมเย็น',
    'โกโก้เย็น',
    'นมสดเย็น',
  ]);
});

it('ชุดนำเข้าแบบเดิมที่ไม่มีตัวเลือกยังใช้ได้', () => {
  const batch = { id: id(1), categories: [], products: [{ id: id(2), name: 'ก', priceSatang: 1 }] };
  expect(productImportSchema.parse(batch)).toMatchObject({
    source: 'excel',
    modifierGroups: [],
    products: [{ modifierGroupIds: [] }],
  });
});

it('ชุดนำเข้าไม่รับกลุ่มซ้ำ ตัวเลือกซ้ำข้ามกลุ่ม และตัวเลือกของสินค้าชั่งน้ำหนัก', () => {
  const group = (groupId: number, modifierId: number) => ({
    id: id(groupId),
    name: `กลุ่ม ${groupId}`,
    minSelect: 0,
    maxSelect: 1,
    modifiers: [
      { id: id(modifierId), name: 'ก', priceSatang: 0, isDefault: false, isAvailable: true },
    ],
  });
  const accepts = (modifierGroups: object[], product: object = {}) =>
    productImportSchema.safeParse({
      id: id(1),
      categories: [],
      modifierGroups,
      products: [{ id: id(2), name: 'ก', priceSatang: 1, modifierGroupIds: [id(10)], ...product }],
    }).success;
  expect(accepts([group(10, 20), group(11, 21)])).toBe(true);
  expect(accepts([group(10, 20), group(10, 21)])).toBe(false);
  expect(accepts([group(10, 20), group(11, 20)])).toBe(false);
  expect(accepts([group(10, 20)], { sellBy: 'weight' })).toBe(false);
});
