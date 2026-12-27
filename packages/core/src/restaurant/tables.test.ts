import { expect, it } from 'vitest';
import {
  createTablesSchema,
  MAX_TABLES,
  serviceChargeRate,
  tableLabel,
  tableNameKey,
  tableOrderSchema,
  tableServiceCharge,
  updateTableSchema,
  usesTables,
} from './index.ts';

const id = (n: number) => `01900000-0000-7000-8000-${n.toString().padStart(12, '0')}`;
const table = (n: number, change: object = {}) => ({
  id: id(n),
  name: `โต๊ะ ${n}`,
  zone: null,
  ...change,
});
const many = (count: number) => Array.from({ length: count }, (_, index) => table(index + 1));
const accepts = (tables: object[]) => createTablesSchema.safeParse({ tables }).success;

it('ชื่อที่ต่างกันแค่เว้นวรรคเป็นชื่อเดียวกัน แต่เลขสองตัวที่เว้นกันไม่ใช่เลขเดียว', () => {
  for (const name of ['โต๊ะ1', ' โต๊ะ  1 ', 'โต๊ะ\u00a01', 'โต๊ะ\u200b1', 'โต๊ะ \u200b 1']) {
    expect(tableNameKey(name), JSON.stringify(name)).toBe(tableNameKey('โต๊ะ 1'));
  }
  expect(tableNameKey('ริม น้ำ ใน')).toBe(tableNameKey('ริมน้ำใน'));
  expect(tableNameKey('a1')).toBe(tableNameKey('A 1'));
  expect(tableNameKey('1 12')).not.toBe(tableNameKey('11 2'));
  expect(tableNameKey('๑ ๑')).not.toBe(tableNameKey('๑๑'));
  expect(accepts([table(1), table(2, { name: 'โต๊ะ1' })])).toBe(false);
});

it('ใช้โต๊ะเฉพาะร้านที่เปิดเอง', () => {
  expect(usesTables({ modules: { tables: true } })).toBe(true);
  for (const tables of [undefined, false, null, 'true', 1]) {
    expect(usesTables({ modules: { tables } }), String(tables)).toBe(false);
  }
});

it('คิดค่าบริการเฉพาะอัตราที่เลือกได้ ค่าอื่นถือว่าไม่คิด', () => {
  const rate = (serviceChargeBp: unknown) =>
    serviceChargeRate({ modules: { service_charge_bp: serviceChargeBp } });
  expect([300, 500, 700, 1000].map(rate)).toEqual([300, 500, 700, 1000]);
  for (const value of [undefined, null, 0, 750, 3000, -1, '1000']) {
    expect(rate(value), String(value)).toBe(0);
  }
});

it('ร้านจด VAT ไม่คิดค่าบริการทั้งบิลเมื่อมีสินค้ายกเว้น และไม่รู้อัตราถือว่าจด', () => {
  const food = { taxCategory: 'vat' } as const;
  const egg = { taxCategory: 'exempt' } as const;
  const of = (vatRateBp: number | null | undefined, lines: (typeof food | typeof egg)[]) =>
    tableServiceCharge({ rateBp: 1000, vatRateBp }, lines);
  expect(of(700, [food])).toEqual({ status: 'charged', rateBp: 1000, serviceChargeBp: 1000 });
  for (const vatRateBp of [700, undefined]) {
    expect(of(vatRateBp, [food, egg])).toMatchObject({ status: 'exempt', serviceChargeBp: 0 });
  }
  expect(of(null, [food, egg])).toMatchObject({ status: 'charged', serviceChargeBp: 1000 });
  const waived = { rateBp: 1000, vatRateBp: 700, isWaived: true };
  expect(tableServiceCharge(waived, [food])).toMatchObject({
    status: 'waived',
    serviceChargeBp: 0,
  });
  expect(tableServiceCharge({ ...waived, rateBp: 0 }, [egg]).status).toBe('none');
});

it('เพิ่มหลายโต๊ะในครั้งเดียว ตัดช่องว่างหัวท้าย และไม่เกินเพดาน', () => {
  const parsed = createTablesSchema.parse({ tables: [table(1, { name: ' บาร์ ', zone: ' สวน ' })] });
  expect(parsed.tables).toEqual([{ id: id(1), name: 'บาร์', zone: 'สวน' }]);
  expect(accepts(many(MAX_TABLES))).toBe(true);
  expect(accepts(many(MAX_TABLES + 1))).toBe(false);
});

it.each<[string, object[]]>([
  ['ไม่มีโต๊ะ', []],
  ['ชื่อว่าง', [table(1, { name: '  ' })]],
  ['ชื่อยาวเกินไป', [table(1, { name: 'ก'.repeat(41) })]],
  ['โซนว่าง', [table(1, { zone: '' })]],
  ['ชื่อมีอักขระควบคุม', [table(1, { name: 'โต๊ะ\n1' })]],
  ['ชื่อซ้ำกัน', [table(1), table(2, { name: 'โต๊ะ 1 ' })]],
  ['รหัสซ้ำกัน', [table(10), table(11, { id: id(10) })]],
  ['ช่องที่ไม่รู้จัก', [table(1, { shopId: id(9) })]],
])('ไม่รับเมื่อ%s', (_name, tables) => {
  expect(accepts(tables)).toBe(false);
});

it('แก้ต้องบอกค่าที่เห็น และเลิกใช้พร้อมแก้ชื่อไม่ได้', () => {
  const values = { name: 'โต๊ะ 1', zone: null };
  expect(updateTableSchema.safeParse({ rev: 1, ...values }).success).toBe(true);
  expect(updateTableSchema.safeParse({ rev: 1, archived: true }).success).toBe(true);
  for (const wrong of [
    values,
    { rev: 1 },
    { rev: 1, archived: false },
    { rev: 1, archived: true, ...values },
  ]) {
    expect(updateTableSchema.safeParse(wrong).success, JSON.stringify(wrong)).toBe(false);
  }
  expect(tableOrderSchema.safeParse({ ids: ['1'] }).success).toBe(false);
});

it('เรียกชื่อโต๊ะโดยไม่ซ้ำคำว่าโต๊ะ', () => {
  expect(['5', 'A1', 'โต๊ะ 5'].map(tableLabel)).toEqual(['โต๊ะ 5', 'โต๊ะ A1', 'โต๊ะ 5']);
});
