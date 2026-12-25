import { type CatalogProduct, createProductSchema, productImportSchema } from '@pos/core';
import { expect, it } from 'vitest';
import { buildStarter, checkStarter, starterRows } from './starter-draft.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const saved = (name: string): CatalogProduct => ({
  ...createProductSchema.parse({ id: id(1), name, priceSatang: 100 }),
  rev: 1,
  onHandMilli: 0,
});
const edited = (key: string, part: object) =>
  starterRows().map((row) => (row.key === key ? { ...row, ...part } : row));

it('ชุดที่ได้ผ่านกฎของเซิร์ฟเวอร์ และแต่ละเมนูได้หมวดกับตัวเลือกของตัวเอง', () => {
  const { ready } = checkStarter(starterRows(), []);
  const batch = buildStarter(ready, []);
  expect(productImportSchema.parse(batch)).toEqual(batch);
  expect(batch).toMatchObject({ source: 'starter_menu' });
  expect(batch.categories.map(({ name }) => name)).toEqual(['กาแฟ', 'ชาและนม', 'ขนม']);

  const groupNames = new Map(batch.modifierGroups.map(({ id, name }) => [id, name]));
  const categoryNames = new Map(batch.categories.map(({ id, name }) => [id, name]));
  const summary = (name: string) => {
    const product = batch.products.find((item) => item.name === name);
    return [
      product?.priceSatang,
      categoryNames.get(product?.categoryId ?? ''),
      ...(product?.modifierGroupIds ?? []).map((group) => groupNames.get(group)),
    ];
  };
  expect(summary('เอสเพรสโซ')).toEqual([5000, 'กาแฟ']);
  expect(summary('ลาเต้เย็น')).toEqual([6500, 'กาแฟ', 'ขนาด', 'ความหวาน', 'เพิ่มเติม']);
  expect(summary('ชาไทยเย็น')).toEqual([5000, 'ชาและนม', 'ขนาด', 'ความหวาน']);
  expect(summary('บราวนี่')).toEqual([4500, 'ขนม']);
  expect(batch.products.some((item) => item.trackStock || item.costSatang !== null)).toBe(false);
});

it('ใช้หมวดเดิมที่ชื่อตรงกัน และไม่สร้างหมวดหรือตัวเลือกที่ไม่มีใครใช้', () => {
  const rows = starterRows().map((row) => ({ ...row, isIncluded: row.categoryName === 'ขนม' }));
  const { ready } = checkStarter(rows, []);
  const batch = buildStarter(ready, [{ id: id(5), rev: 1, name: ' ขนม ' }]);
  expect(batch.categories).toEqual([]);
  expect(batch.modifierGroups).toEqual([]);
  expect(batch.products.map(({ categoryId }) => categoryId)).toEqual([id(5), id(5), id(5)]);
});

it('ชื่อที่ร้านมีแล้วไม่ถูกเพิ่ม แต่แก้ชื่อแล้วเพิ่มได้', () => {
  const products = [saved('ลาเต้เย็น')];
  const first = checkStarter(starterRows(), products);
  expect([...first.existing]).toEqual(['ลาเต้เย็น']);
  expect(first.ready).toHaveLength(11);
  expect(first.errors.size).toBe(0);
  const renamed = checkStarter(edited('ลาเต้เย็น', { name: 'ลาเต้สูตรร้าน' }), products);
  expect(renamed.existing.size).toBe(0);
  expect(renamed.ready).toHaveLength(12);
});

it('บอกช่องที่ต้องแก้เฉพาะแถวที่เลือก', () => {
  const error = (part: object) => checkStarter(edited('ลาเต้เย็น', part), []).errors.get('ลาเต้เย็น');
  expect(error({ name: '  ' })?.name).toBe('กรุณาใส่ชื่อสินค้า');
  expect(error({ price: 'หกสิบ' })?.price).toBe('ใส่ราคาเป็นตัวเลข');
  expect(error({ price: '' })?.price).toBe('ใส่ราคาเป็นตัวเลข');
  expect(error({ price: '', isIncluded: false })).toBeUndefined();
  expect(error({ price: '65.50' })).toBeUndefined();
  expect(
    checkStarter(edited('ลาเต้เย็น', { name: 'อเมริกาโน่เย็น' }), []).errors.get('ลาเต้เย็น')?.name,
  ).toBe('ชื่อนี้ซ้ำกับอีกเมนู');
});
