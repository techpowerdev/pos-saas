import { readFile } from 'node:fs/promises';
import {
  type CatalogProduct,
  createProductSchema,
  MAX_PRODUCTS,
  productImportSchema,
} from '@pos/core';
import { describe, expect, it } from 'vitest';
import {
  assignColumn,
  columnLetter,
  columnsOf,
  guessColumns,
  guessHeader,
  guessSheet,
  IMPORT_FIELDS,
  isWithoutVat,
  NO_HEADER,
} from './import-columns.ts';
import { type Cell, readImportFile } from './import-file.ts';
import { buildImport, checkRows } from './import-rows.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const saved = (name: string, values: object = {}): CatalogProduct => ({
  ...createProductSchema.parse({ id: id(1), name, priceSatang: 100, ...values }),
  rev: 1,
  onHandMilli: 0,
});

describe('อ่านไฟล์', () => {
  const template = async () =>
    new Blob([
      new Uint8Array(await readFile(new URL('product-import-template.xlsx', import.meta.url))),
    ]);

  it('ไฟล์ตัวอย่างที่ให้ดาวน์โหลดจับคู่ได้ครบทุกช่อง และแผ่นตัวอย่างไม่มีแถวที่ผิด', async () => {
    const { sheets = [] } = await readImportFile(await template());
    expect(guessSheet(sheets)).toBe(0);
    const [blank, sample] = sheets;
    if (!blank || !sample) throw new Error('ไฟล์ตัวอย่างต้องมีสองแผ่น');
    expect(blank.rows).toHaveLength(1);
    const columns = guessColumns(blank.rows[guessHeader(blank)], true);
    expect(Object.keys(columns).sort()).toEqual([...IMPORT_FIELDS].sort());
    const check = checkRows({
      sheet: sample,
      headerIndex: 0,
      columns,
      catalog: { products: [], categories: [], vatRegistered: true },
      edits: new Map(),
      skipped: new Set(),
      imported: new Map(),
    });
    expect([check.fresh.length, check.invalid, check.existing]).toEqual([4, [], []]);
  });

  it('บอกวิธีแก้เมื่อไฟล์เปิดไม่ได้', async () => {
    const whole = await template();
    const legacy = Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
    const errorOf = async (file: Blob) => (await readImportFile(file)).error;
    expect(await errorOf(new Blob(['ชื่อ,ราคา\nก,5']))).toContain('ไม่ใช่ .xlsx');
    expect(await errorOf(new Blob([legacy]))).toContain('.xls');
    expect(await errorOf(whole.slice(0, 3000))).toContain('ไฟล์อาจเสีย');
    expect(await errorOf(new Blob([]))).toBeDefined();
    expect(await errorOf(new Blob([new Uint8Array(5 * 1024 * 1024 + 1)]))).toContain('5 MB');
  });
});

describe('จับคู่คอลัมน์', () => {
  const guess = (...header: Cell[]) => guessColumns(header, true);

  it('ไม่ใช้ราคาที่ยังไม่รวม VAT และเลือกคอลัมน์ที่บอกว่ารวมแล้วก่อน', () => {
    for (const header of [
      'ราคา (ไม่รวม VAT)',
      'ราคาขาย (ก่อน VAT)',
      'ราคา (ไม่รวมภาษี',
      'ราคา (บาท) ไม่รวม VAT',
      'Price (excl. VAT)',
      'Price [Before Tax]',
      'ราคา (ไม่รวมภาษีมูลค่าเพิ่ม)',
      'ราคาไม่ได้รวม VAT',
      'ราคา (ยังไม่ได้รวมภาษี)',
      'ราคาไม่รวม VAT 7.00%',
      'ราคา (ไม่รวม 7% VAT)',
      'ราคา (VAT ยังไม่รวม)',
      'Price not incl. VAT',
      'Price (not including 7% VAT)',
      'Price VAT not included',
      'Price (VAT is not included)',
      'Price (VAT 7% excluded)',
      'Price exclude VAT',
    ]) {
      expect([header, isWithoutVat(header), guess(header)]).toEqual([header, true, {}]);
      expect(guess(header, 'ราคา (รวม VAT)')).toEqual({ price: 1 });
    }
    expect(guess('ราคา', 'ราคาขาย (รวม VAT)')).toEqual({ price: 1 });
    expect(guess('ราคาขาย (รวม VAT)', 'ราคา')).toEqual({ price: 0 });
    for (const header of [
      'ราคารวม VAT',
      'ราคาขายรวมภาษี',
      'ราคา (รวม VAT 7%)',
      'ราคาขาย (รวมภาษีมูลค่าเพิ่มแล้ว)',
      'Price incl. VAT',
      'ราคารวม VAT 7.00%',
      'ราคา (รวม 7% VAT)',
      'ราคา (VAT 7% รวมแล้ว)',
      'Price VAT included',
      'Price (VAT is included)',
      'Price (VAT 7% inclusive)',
      'Selling Price (VAT incl.)',
      'Price include VAT',
    ]) {
      expect([header, guess('ราคา', header)]).toEqual([header, { price: 1 }]);
      expect([header, guess(header, 'ราคา')]).toEqual([header, { price: 0 }]);
      expect([header, isWithoutVat(header)]).toEqual([header, false]);
    }
    expect(guess('ราคารวม', 'รวม VAT', 'VAT included', 'ยอด VAT รวม')).toEqual({});
    expect(isWithoutVat('Amount incl. VAT')).toBe(false);
    expect(['ราคา (รวม VAT)', 'Price (incl. VAT)', 'ราคา', null].map(isWithoutVat)).toEqual(
      Array(4).fill(false),
    );
  });

  it('คำในวงเล็บที่ทำให้เป็นคนละเรื่องไม่ถูกเดา และร้านที่ไม่จด VAT ไม่จับคู่ช่อง VAT', () => {
    expect(guess('จำนวน (ต่อแพ็ค)', 'คงเหลือ (ชิ้น)')).toEqual({ stock: 1 });
    expect(guessColumns(['ชื่อ', 'VAT'], false)).toEqual({ name: 0 });
  });

  it('ไม่สนใจตัวพิมพ์ ช่องว่าง เครื่องหมาย และคำในวงเล็บ', () => {
    expect(guess('ลำดับ', ' รายการ ', 'ราคา / หน่วย (บาท)', 'BAR-CODE', 'สต็อก คงเหลือ', null)).toEqual(
      { name: 1, price: 2, barcode: 3, stock: 4 },
    );
    expect(guess('ราคาขาย', 'ราคา', 'ต้นทุน', 'รหัส')).toEqual({ price: 0, cost: 2 });
  });

  it('หัวตารางไม่ต้องอยู่แถวแรก และข้ามแผ่นที่ไม่ใช่รายการสินค้า', () => {
    const cover = { name: 'ปก', rows: [['ร้านสมมติ']] };
    const list = { name: 'ของ', rows: [['สต๊อกเดือนนี้'], [], ['ชื่อ', 'ราคา'], ['ก', 5]] };
    expect(guessSheet([cover, list])).toBe(1);
    expect(guessHeader(list)).toBe(2);
    expect(guessHeader({ name: '', rows: [[], ['อะไรก็ได้', 'x']] })).toBe(1);
    expect([guessHeader({ name: '', rows: [] }), guessSheet([])]).toEqual([0, 0]);
  });

  it('คอลัมน์หนึ่งใช้ได้ช่องเดียว', () => {
    expect(assignColumn({ name: 0, price: 1 }, 'cost', 1)).toEqual({ name: 0, cost: 1 });
    expect(assignColumn({ name: 0, price: 1 }, 'price', null)).toEqual({ name: 0 });
  });

  it('บอกชื่อคอลัมน์แบบ Excel พร้อมตัวอย่าง และซ่อนคอลัมน์ว่าง', () => {
    expect([0, 25, 26, 701, 702].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
    const rows = [
      ['ชื่อ', null, null],
      ['ก', null, null],
      [null, null, 5],
      ['ข', null, 6],
      ['ค', null, 7],
    ];
    expect(columnsOf({ name: '', rows }, 0)).toEqual([
      { index: 0, label: 'A: ชื่อ', samples: ['ก', 'ข'], isEmpty: false },
      { index: 2, label: 'C: ไม่มีหัวคอลัมน์', samples: ['5', '6'], isEmpty: false },
    ]);
  });
});

const COLUMNS = Object.fromEntries(IMPORT_FIELDS.map((field, index) => [field, index]));
type Values = Partial<Record<(typeof IMPORT_FIELDS)[number], Cell>>;
/** ตรวจแถวที่เริ่มจากแถว 2 ใน Excel */
const check = (rows: Values[], change: Partial<Parameters<typeof checkRows>[0]> = {}) =>
  checkRows({
    sheet: {
      name: '',
      rows: [[], ...rows.map((row) => IMPORT_FIELDS.map((field) => row[field] ?? null))],
    },
    headerIndex: 0,
    columns: COLUMNS,
    catalog: { products: [], categories: [], vatRegistered: true },
    edits: new Map(),
    skipped: new Set(),
    imported: new Map(),
    ...change,
  });
const item = (values: Values = {}): Values => ({ name: 'ก', price: 5, ...values });
const errorsOf = (values: Values) => check([item(values)]).invalid[0]?.errors ?? {};
const valuesOf = (values: Values) => check([item(values)]).fresh[0];

describe('ตรวจแถว', () => {
  it('ใส่แค่ชื่อกับราคา ได้ค่าตั้งต้นเดียวกับการเพิ่มทีละตัว', () => {
    expect(valuesOf({ name: ' ชาไทย ', price: 19.989999999999998 })).toMatchObject({
      number: 2,
      values: {
        name: 'ชาไทย',
        priceSatang: 1999,
        costSatang: null,
        sku: null,
        barcodes: [],
        unitName: 'ชิ้น',
        sellBy: 'piece',
        taxCategory: 'vat',
        trackStock: false,
      },
      openingMilli: null,
      categoryName: null,
    });
  });

  it.each<[Values, string, string]>([
    [{ price: null }, 'price', 'ไม่มีราคาขาย'],
    [{ price: 'สิบบาท' }, 'price', 'ใส่เป็นตัวเลข'],
    [{ price: 19.995 }, 'price', 'ใส่เป็นตัวเลข'],
    [{ price: -1 }, 'price', 'ใส่เป็นตัวเลข'],
    [{ name: null }, 'name', 'กรุณาใส่ชื่อสินค้า'],
    [{ cost: 'x' }, 'cost', 'ใส่เป็นตัวเลข'],
    [{ stock: -3 }, 'stock', 'จำนวนเต็ม'],
    [{ stock: 1.5 }, 'stock', 'จำนวนเต็ม'],
    [{ stock: 1.2345, unit: 'กก.' }, 'stock', '3 ตำแหน่ง'],
    [{ barcode: '8.85E+12' }, 'barcode', 'ตัดเลขท้าย'],
    [{ barcode: 8.85e19 }, 'barcode', 'ตัดเลขท้าย'],
    [{ barcode: 1_234_567_890_123_456 }, 'barcode', 'ตัดเลขท้าย'],
    [{ barcode: '123' }, 'barcode', 'สั้นเกินไป'],
    [{ barcode: '8850000000017, 8850000000017' }, 'barcode', 'ซ้ำ'],
    [{ barcode: '885000000001,0885000000001' }, 'barcode', 'ซ้ำ'],
    [{ barcode: '88.5E+11' }, 'barcode', 'ตัดเลขท้าย'],
    [{ barcode: 8_850_000_000_017.5 }, 'barcode', 'จุดทศนิยม'],
    [{ barcode: 123_456_789.5 }, 'barcode', 'จุดทศนิยม'],
    [{ barcode: '8850000000024, 8850000000017.00' }, 'barcode', 'จุดทศนิยม'],
    [{ sku: 1e20 }, 'sku', 'ตัดเลขท้าย'],
    [{ vat: 'บางส่วน' }, 'vat', 'เลือกว่ามี VAT'],
    [{ vat: '.7' }, 'vat', 'เลือกว่ามี VAT'],
    [{ vat: 10 }, 'vat', 'เลือกว่ามี VAT'],
    [{ unit: 'ห'.repeat(21) }, 'unit', 'ยาวเกินไป'],
    [{ category: 'ห'.repeat(61) }, 'category', 'ยาวเกินไป'],
  ])('%j ต้องแก้ช่อง %s', (values, field, message) => {
    const errors = errorsOf(values);
    expect(Object.keys(errors)).toEqual([field]);
    expect(Object.values(errors)[0]).toContain(message);
  });

  it('บาร์โค้ดหลายเลข เลขที่เป็นตัวเลข และเลข 0 ข้างหน้าที่เป็นข้อความ', () => {
    const codes = (barcode: Cell) => valuesOf({ barcode })?.values.barcodes;
    expect(codes('8850000000017, 0012345678905,')).toEqual(['8850000000017', '0012345678905']);
    expect(codes(8_850_000_000_017)).toEqual(['8850000000017']);
    for (const between of [';', ' / ', '/', ' ', '\n']) {
      const both = ['8850000000017', '8850000000024'];
      expect(codes(both.join(between))).toEqual(both);
    }
    expect(codes("'8850000000017")).toEqual(['8850000000017']);
    expect(codes('AB 12/3')).toEqual(['AB 12/3']);
    expect(codes('AB-12.3')).toEqual(['AB-12.3']);
  });

  it('เตือนเลขที่อาจขาด 0 ข้างหน้าเฉพาะช่องตัวเลข โดยไม่เติมให้ และหยุดเตือนเมื่อแก้แล้ว', () => {
    const rows = [
      item({ name: 'ก', barcode: 12_345_678_905 }),
      item({ name: 'ข', barcode: 1_234_565 }),
      item({ name: 'ค', barcode: '12345678906' }),
      item({ name: 'ง', barcode: 8_850_000_000_017 }),
    ];
    const { shortBarcodes, fresh } = check(rows);
    expect(shortBarcodes.map(({ number }) => number)).toEqual([2, 3]);
    expect(fresh[0]?.values.barcodes).toEqual(['12345678905']);
    const text = { ...(fresh[0]?.text as NonNullable<(typeof fresh)[0]>['text']) };
    text.barcode = '012345678905';
    const edited = check(rows, { edits: new Map([[2, text]]) });
    expect(edited.shortBarcodes.map(({ number }) => number)).toEqual([3]);
    expect(edited.fresh[0]?.values.barcodes).toEqual(['012345678905']);
  });

  it('ราคาที่พิมพ์หน่วยเงินมาด้วย', () => {
    for (const price of ['฿65', '65 บาท', '65.-', '65.00 THB', ' ฿ 65 ']) {
      expect(valuesOf({ price })?.values.priceSatang).toBe(6500);
    }
    expect(errorsOf({ price: '65 เหรียญ' }).price).toBeDefined();
  });

  it('หน่วยกิโลกรัมขายตามน้ำหนัก หน่วยอื่นเป็นชิ้น', () => {
    for (const unit of ['กก.', 'กก', 'กิโล', ' กิโลกรัม ', 'KG', 'kg.', 'ก.ก.']) {
      expect(valuesOf({ unit, stock: 35.5 })).toMatchObject({
        values: { sellBy: 'weight', unitName: 'กก.', trackStock: true },
        openingMilli: 35_500,
      });
    }
    expect(valuesOf({ unit: 'ขวด' })?.values).toMatchObject({ sellBy: 'piece', unitName: 'ขวด' });
  });

  it('ยอด 0 ตัดสต๊อก ยอดว่างไม่ตัด', () => {
    expect(valuesOf({ stock: 0 })).toMatchObject({ values: { trackStock: true }, openingMilli: 0 });
    expect(valuesOf({ stock: ' ' })).toMatchObject({ values: { trackStock: false } });
    expect(valuesOf({ stock: '1,200' })?.openingMilli).toBe(1_200_000);
  });

  it('VAT ตามคำที่รู้จัก และร้านที่ไม่จดไม่ดูช่องนี้', () => {
    const tax = (vat: Cell) => valuesOf({ vat })?.values.taxCategory;
    for (const vat of [null, 'มี', 'VAT', '7%', 7, 0.07, 'มี VAT']) expect(tax(vat)).toBe('vat');
    for (const vat of ['ยกเว้น', 'ไม่มี', 'Exempt', 0, '0%']) expect(tax(vat)).toBe('exempt');
    const catalog = { products: [], categories: [], vatRegistered: false };
    expect(check([item({ vat: 'บางส่วน' })], { catalog }).fresh).toHaveLength(1);
  });

  it('ข้ามแถวว่าง และเลขแถวยังตรงกับ Excel แม้ไม่มีหัวตาราง', () => {
    const { fresh, invalid } = check([item(), {}, item({ name: 'ข' }), { name: 'ค' }]);
    expect(fresh.map(({ number }) => number)).toEqual([2, 4]);
    expect(invalid.map(({ number }) => number)).toEqual([5]);
    const sheet = { name: '', rows: [['ก', 5]] };
    const first = check([], { sheet, headerIndex: NO_HEADER, columns: { name: 0, price: 1 } });
    expect(first.fresh.map(({ number }) => number)).toEqual([1]);
  });

  it('ซ้ำกันในไฟล์ แถวหลังต้องแก้และบอกแถวแรก แถวที่ผิดไม่ขวางแถวอื่น', () => {
    const { fresh, invalid } = check([
      item({ name: 'ก', barcode: '012345678905' }),
      item({ name: 'ข', barcode: 'A999, 0012345678905' }),
      item({ name: 'ค', sku: 'S1' }),
      item({ name: 'ง', sku: 'S1', price: null }),
      item({ name: 'จ' }),
      item({ name: ' จ ' }),
      item({ name: 'ฉ', price: null }),
      item({ name: 'ฉ' }),
      item({ name: 'ก', barcode: 'A111' }),
    ]);
    expect(fresh.map(({ number }) => number)).toEqual([2, 4, 6, 9, 10]);
    expect(invalid.map(({ number, errors }) => [number, errors])).toEqual([
      [3, { barcode: 'บาร์โค้ดซ้ำกับแถว 2 ก' }],
      [5, { price: 'ไม่มีราคาขาย', sku: 'รหัสสินค้าซ้ำกับแถว 4 ค' }],
      [7, { name: 'ชื่อซ้ำกับแถว 6 จ' }],
      [8, { price: 'ไม่มีราคาขาย' }],
    ]);
  });

  it('ข้ามที่มีในร้านแล้วแม้แถวนั้นผิด และข้ามแถวที่ผู้ใช้ไม่เอา', () => {
    const products = [saved('น้ำปลา', { barcodes: ['8850000000017'] })];
    const catalog = { products, categories: [], vatRegistered: true };
    const rows = [item({ name: 'ชื่ออื่น', barcode: 8_850_000_000_017, price: null }), item()];
    const { fresh, existing, invalid } = check(rows, { catalog, skipped: new Set([3]) });
    expect([fresh, invalid]).toEqual([[], []]);
    expect(existing).toMatchObject([{ number: 2, sameAs: 'น้ำปลา' }]);
  });

  it('แถวที่เหลือหลังนำเข้ายังเทียบกับแถวที่เข้าไปแล้ว', () => {
    const rows = [item({ name: 'ก', sku: 'S1' }), item({ name: 'ข', sku: 'S1' })];
    const { fresh, existing, invalid } = check(rows, {
      catalog: { products: [saved('ก', { sku: 'S1' })], categories: [], vatRegistered: true },
      imported: new Map([[2, id(1)]]),
    });
    expect([fresh, existing]).toEqual([[], []]);
    expect(invalid[0]?.errors.sku).toBe('รหัสสินค้าซ้ำกับแถว 2 ก');
  });
});

describe('ชุดที่ส่ง', () => {
  it('ใช้หมวดเดิม สร้างหมวดใหม่ครั้งเดียว และผ่านการตรวจของเซิร์ฟเวอร์', () => {
    const categories = [{ id: id(5), rev: 1, name: 'Snack' }];
    const found = check(
      [
        item({ name: 'ก', category: ' snack ' }),
        item({ name: 'ข', category: 'ของใช้', stock: 3 }),
        item({ name: 'ค', category: 'ของใช้ ' }),
        item({ name: 'ง' }),
      ],
      { catalog: { products: [], categories, vatRegistered: true } },
    );
    expect(found.newCategories).toEqual(['ของใช้']);
    const batch = productImportSchema.parse(buildImport(found, categories));
    const added = batch.categories[0]?.id;
    expect(batch.products.map(({ categoryId }) => categoryId)).toEqual([id(5), added, added, null]);
    expect(batch.products[1]).toMatchObject({ openingMilli: 3000, trackStock: true });
  });

  it('ทุกชุดที่หน้าตรวจให้ผ่าน เซิร์ฟเวอร์ต้องรับ', () => {
    // สุ่มแบบเดิมทุกครั้งจากค่าที่ชนกันง่าย
    let seed = 7;
    const random = (size: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % size;
    };
    const pick = (values: readonly Cell[]) => values[random(values.length)] ?? null;
    const codes = ['885000000001', '0885000000001', 885_000_000_001, 'A 1', 'a 1', "'A 1", null];
    let sent = 0;
    for (let round = 0; round < 500; round += 1) {
      const rows = Array.from({ length: 8 }, () => ({
        name: pick(['ก', ' ก ', 'Tea', 'TEA', 'tea  x', 'tea x', 'ข', 'ค']),
        price: pick([5, 19.989999999999998, '1,000 บาท', 0]),
        barcode: random(2) ? pick(codes) : `${pick(codes)},${pick(codes)}`,
        sku: pick(['S1', ' S1 ', 's1', 1, null, null]),
        category: pick(['หมวด', 'หมวด ', 'Cat', 'CAT', null]),
        stock: pick([0, 1, '1,200', null]),
        unit: pick(['กก.', 'ขวด', null]),
      }));
      const found = check(rows);
      if (found.fresh.length === 0) continue;
      sent += found.fresh.length;
      expect(productImportSchema.safeParse(buildImport(found, [])).error).toBeUndefined();
    }
    expect(sent).toBeGreaterThan(500);
  });

  it('บอกว่าเกินเพดานเท่าไร', () => {
    const many = Array.from({ length: MAX_PRODUCTS }, (_, n) => item({ name: `ส${n}` }));
    const products = [saved('เดิม')];
    const limitOf = (
      rows: Values[],
      categories: { id: string; rev: number; name: string }[] = [],
    ) => check(rows, { catalog: { products, categories, vatRegistered: false } }).limitError;
    expect(limitOf(many)).toContain('เกินไป 1 ตัว');
    expect(limitOf(many.slice(1))).toBeNull();
    const kinds = Array.from({ length: 101 }, (_, n) => item({ name: `ส${n}`, category: `ห${n}` }));
    expect(limitOf(kinds)).toContain('เกินไป 1 หมวด');
    const coded = Array.from({ length: 2001 }, (_, n) =>
      item({
        name: `ส${n}`,
        barcode: [0, 1, 2, 3, 4].map((k) => String(100_000 + n * 5 + k)).join(','),
      }),
    );
    expect(limitOf(coded)).toContain('10,005');
  });
});
