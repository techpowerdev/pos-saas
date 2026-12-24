import { describe, expect, it } from 'vitest';
import {
  changesFrom,
  checkDraft,
  type Draft,
  differentFields,
  draftOf,
  EMPTY_DRAFT,
  type FormValues,
  mergeChanges,
} from './draft.ts';

const [SIZE, SWEET] = [
  '00000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000002',
] as const;

const base: FormValues = {
  name: 'ลาเต้เย็น',
  categoryId: null,
  sku: 'CF-02',
  priceSatang: 1999,
  costSatang: 1,
  sellBy: 'piece',
  unitName: 'แก้ว',
  taxCategory: 'vat',
  trackStock: false,
  lowStockMilli: null,
  barcodes: ['1111', '2222'],
  modifierGroupIds: [SIZE, SWEET],
};

describe('ช่องกรอกกับค่าที่ส่ง', () => {
  it('แปลงไปกลับได้ค่าเดิมทุกสตางค์', () => {
    for (const priceSatang of [0, 1, 29, 1999, 123_450, 100_000_000]) {
      const values = { ...base, priceSatang, costSatang: priceSatang };
      expect(checkDraft(draftOf(values), true)).toEqual({ values });
    }
  });

  it('อ่านจำนวนที่เตือนเฉพาะเมื่อตัดสต๊อก และชิ้นต้องเป็นจำนวนเต็ม', () => {
    const draft: Draft = { ...draftOf(base), trackStock: true, lowStock: '1,200' };
    expect(checkDraft(draft, false).values?.lowStockMilli).toBe(1_200_000);
    expect(checkDraft({ ...draft, lowStock: '' }, false).values?.lowStockMilli).toBe(null);
    expect(checkDraft({ ...draft, lowStock: '0.5' }, false).errors).toHaveProperty('lowStockMilli');
    const weighed: Draft = { ...draft, sellBy: 'weight', lowStock: '0.5' };
    expect(checkDraft(weighed, false).values?.lowStockMilli).toBe(500);
    const off: Draft = { ...draft, trackStock: false, lowStock: 'x' };
    expect(checkDraft(off, false).values?.lowStockMilli).toBe(null);
  });

  it('ใส่ชื่อและราคาอย่างเดียวได้ และตัดช่องบาร์โค้ดที่ว่าง', () => {
    const draft: Draft = { ...EMPTY_DRAFT, name: ' โซดา ', price: '1,234.5', barcodes: ['', ' '] };
    expect(checkDraft(draft, false).values).toMatchObject({
      name: 'โซดา',
      priceSatang: 123_450,
      costSatang: null,
      sku: null,
      barcodes: [],
    });
  });

  it('บอกทุกช่องที่ผิดพร้อมกัน', () => {
    const draft: Draft = { ...EMPTY_DRAFT, price: '', cost: 'x', unitName: '', barcodes: ['12'] };
    expect(Object.keys(checkDraft(draft, false).errors ?? {}).sort()).toEqual([
      'barcodes',
      'costSatang',
      'name',
      'priceSatang',
      'unitName',
    ]);
  });

  it('ลบต้นทุนที่เคยใส่ไม่ได้', () => {
    const draft = { ...draftOf(base), cost: '' };
    expect(checkDraft(draft, true).errors?.costSatang).toContain('ใส่ 0');
    expect(checkDraft(draft, false).values?.costSatang).toBeNull();
  });
});

describe('รวมค่าที่แก้พร้อมกัน', () => {
  it('ส่งเฉพาะช่องที่แก้ และไม่สนลำดับบาร์โค้ด', () => {
    expect(changesFrom(base, { ...base, priceSatang: 2000, barcodes: ['2222', '1111'] })).toEqual({
      priceSatang: 2000,
    });
  });

  it('คงช่องที่ผู้ใช้แก้ และใช้ค่าล่าสุดในช่องอื่น', () => {
    const mine = { ...base, priceSatang: 7000 };
    const latest = { ...base, priceSatang: 6800, name: 'ลาเต้', costSatang: 5 };
    expect(differentFields(mine, latest)).toEqual(['name', 'priceSatang', 'costSatang']);
    expect(mergeChanges(base, mine, latest)).toEqual({ ...latest, priceSatang: 7000 });
    expect(mergeChanges(null, mine, latest)).toEqual(mine);
  });
});
