import type { Cell, Sheet } from './import-file.ts';

export const IMPORT_FIELDS = [
  'name',
  'price',
  'barcode',
  'category',
  'stock',
  'cost',
  'unit',
  'sku',
  'vat',
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];
/** ลำดับคอลัมน์ในไฟล์ของแต่ละช่อง นับจาก 0 */
export type Columns = Partial<Record<ImportField, number>>;

/** หัวตารางอยู่ได้ไม่เกินแถวนี้ */
export const MAX_HEADER_ROWS = 20;
/** ไฟล์ที่ข้อมูลเริ่มตั้งแต่แถวแรก */
export const NO_HEADER = -1;

/** คำในหัวคอลัมน์ที่ร้านใช้บ่อย คำที่กว้างเกินไป เช่น "รหัส" ให้ผู้ใช้เลือกเอง */
const HEADERS: Record<ImportField, readonly string[]> = {
  name: [
    'ชื่อสินค้า',
    'ชื่อ',
    'สินค้า',
    'รายการ',
    'รายการสินค้า',
    'ชื่อรายการ',
    'ชื่อเมนู',
    'เมนู',
    'รายละเอียดสินค้า',
    'name',
    'product',
    'product name',
    'item',
    'item name',
    'description',
  ],
  price: [
    'ราคาขาย',
    'ราคา',
    'ราคา/หน่วย',
    'ราคาต่อหน่วย',
    'ราคาขาย/หน่วย',
    'ราคาขายต่อหน่วย',
    'ราคาขายปลีก',
    'ราคาปลีก',
    'price',
    'unit price',
    'sale price',
    'selling price',
    'retail price',
  ],
  barcode: [
    'บาร์โค้ด',
    'บาร์โค๊ด',
    'บาร์โคด',
    'รหัสบาร์โค้ด',
    'เลขบาร์โค้ด',
    'barcode',
    'bar code',
    'ean',
    'upc',
    'gtin',
  ],
  category: [
    'หมวด',
    'หมวดหมู่',
    'หมวดสินค้า',
    'หมวดหมู่สินค้า',
    'กลุ่ม',
    'กลุ่มสินค้า',
    'ประเภท',
    'ประเภทสินค้า',
    'category',
    'group',
    'product category',
  ],
  stock: [
    'คงเหลือ',
    'ยอดคงเหลือ',
    'จำนวนคงเหลือ',
    'จำนวน',
    'สต๊อก',
    'สต็อก',
    'สต๊อกคงเหลือ',
    'สต็อกคงเหลือ',
    'stock',
    'qty',
    'quantity',
    'on hand',
    'balance',
  ],
  cost: [
    'ต้นทุน',
    'ราคาทุน',
    'ราคาต้นทุน',
    'ต้นทุน/หน่วย',
    'ต้นทุนต่อหน่วย',
    'ทุน',
    'ราคาซื้อ',
    'cost',
    'unit cost',
    'cost price',
  ],
  unit: ['หน่วย', 'หน่วยนับ', 'หน่วยขาย', 'unit', 'uom'],
  sku: ['รหัสสินค้า', 'sku', 'product code', 'item code', 'product id'],
  vat: ['vat', 'ภาษี', 'ภาษีมูลค่าเพิ่ม', 'ประเภทภาษี', 'tax'],
};

const lettersOf = (text: string) =>
  text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]/gu, '');

/** คำในวงเล็บที่ไม่เปลี่ยนความหมายของหัว คำอื่น เช่น "ต่อแพ็ค" ทำให้เป็นคนละเรื่อง จึงไม่เดา */
const HARMLESS_NOTES = new Set([
  '',
  'บาท',
  'thb',
  'baht',
  'ชิ้น',
  'หน่วย',
  'บาทหน่วย',
  'ถ้ามี',
  'ต้องมี',
  'เฉพาะร้านที่จดvat',
]);

/** VAT ที่อาจมีอัตราอยู่ก่อนหรือหลัง "7%" และ "7.00%" เหลือ 7 และ 700 เมื่อตัดเครื่องหมายแล้ว */
const RATE = '(70{0,2})?';
const VAT = `(of)?${RATE}(ค่า|มูลค่า)?(vat|ภาษี(มูลค่าเพิ่ม)?|tax)${RATE}`;
const INCLUDED = '(included|including|include|inclusive|incl|inc)';

/** เช่น "รวม VAT 7% แล้ว" บอกแค่ว่าเป็นราคาแบบที่ระบบใช้อยู่ */
const WITH_VAT = new RegExp(
  `(ที่)?(รวม|${INCLUDED})${VAT}(แล้ว)?|${VAT}(is)?(${INCLUDED}|รวม(อยู่)?แล้ว)`,
);

/** ไม่สนใจช่องว่าง เครื่องหมาย คำว่ารวม VAT และคำในวงเล็บที่ไม่เปลี่ยนความหมาย เช่น "ราคา (บาท)" */
const headerKey = (text: string) =>
  lettersOf(
    text.replace(/[([]([^)\]]*)[)\]]?/g, (_, note: string) =>
      HARMLESS_NOTES.has(lettersOf(note)) ? '' : note,
    ),
  ).replace(WITH_VAT, '');

const NOT_INCLUDED = `ไม่(ได้)?(รวม|บวก)|not${INCLUDED}`;
const EXCLUDED = '(excluded|excluding|exclude|exclusive|excl)';
const WITHOUT_VAT = new RegExp(
  `(${NOT_INCLUDED}|${EXCLUDED}|ก่อน|ไม่มี|before|without|ex)${VAT}|${VAT}(is|ยัง)?(${NOT_INCLUDED}|${EXCLUDED})`,
);
/** หัวที่บอกว่าราคายังไม่รวม VAT ใช้เป็นราคาขายแล้วราคาจะต่ำไป */
export const isWithoutVat = (header: Cell | undefined) =>
  typeof header === 'string' && WITHOUT_VAT.test(lettersOf(header));
const isWithVat = (header: Cell) =>
  typeof header === 'string' && !isWithoutVat(header) && WITH_VAT.test(lettersOf(header));

const FIELD_OF = new Map(
  IMPORT_FIELDS.flatMap((field) => HEADERS[field].map((text) => [headerKey(text), field] as const)),
);

/** ร้านที่ไม่จด VAT ไม่มีช่อง VAT จึงไม่จับคู่ให้ */
export function guessColumns(header: readonly Cell[] | undefined, vatRegistered: boolean): Columns {
  const columns: Columns = {};
  header?.forEach((cell, index) => {
    const field = typeof cell === 'string' ? FIELD_OF.get(headerKey(cell)) : undefined;
    if (!field || (field === 'vat' && !vatRegistered) || isWithoutVat(cell)) return;
    columns[field] ??= index;
    // ถ้ามีหลายคอลัมน์ราคา ใช้คอลัมน์ที่บอกชัดว่ารวม VAT แล้ว
    const chosen = header[columns.price ?? index];
    if (field === 'price' && isWithVat(cell) && !isWithVat(chosen ?? null)) columns.price = index;
  });
  return columns;
}

const isFilled = (row: readonly Cell[]) => row.some((cell) => cell !== null);
const countOf = (columns: Columns) => Object.keys(columns).length;

/** แถวที่จับคู่ได้มากที่สุดใน 20 แถวแรก ถ้าไม่มีเลยคือแถวแรกที่ไม่ว่าง */
export function guessHeader({ rows }: Sheet): number {
  let best = { index: Math.max(rows.findIndex(isFilled), 0), count: 0 };
  rows.slice(0, MAX_HEADER_ROWS).forEach((row, index) => {
    const count = countOf(guessColumns(row, true));
    if (count > best.count) best = { index, count };
  });
  return best.index;
}

/** แผ่นงานแรกที่จับคู่ได้ทั้งชื่อและราคา ถ้าไม่มีคือแผ่นแรกที่ไม่ว่าง */
export function guessSheet(sheets: readonly Sheet[]): number {
  const matched = sheets.findIndex((sheet) => {
    const { name, price } = guessColumns(sheet.rows[guessHeader(sheet)], true);
    return name !== undefined && price !== undefined;
  });
  if (matched >= 0) return matched;
  return Math.max(
    sheets.findIndex(({ rows }) => rows.some(isFilled)),
    0,
  );
}

/** คอลัมน์หนึ่งใช้ได้ช่องเดียว ช่องเดิมที่ใช้คอลัมน์นี้จึงว่างลง */
export function assignColumn(columns: Columns, field: ImportField, column: number | null): Columns {
  const others = Object.entries(columns).filter(
    ([key, index]) => key !== field && index !== column,
  );
  return { ...Object.fromEntries(others), ...(column === null ? {} : { [field]: column }) };
}

/** ชื่อคอลัมน์แบบ Excel เช่น 0 เป็น A และ 26 เป็น AA */
export function columnLetter(index: number): string {
  const last = String.fromCharCode(65 + (index % 26));
  return index < 26 ? last : columnLetter(Math.floor(index / 26) - 1) + last;
}

/** คอลัมน์ที่มีค่าอย่างน้อยหนึ่งช่อง พร้อมค่าตัวอย่างจากแถวใต้หัวตาราง */
export function columnsOf({ rows }: Sheet, headerIndex: number) {
  const width = rows.reduce((most, row) => Math.max(most, row.length), 0);
  return Array.from({ length: width }, (_, index) => {
    const header = rows[headerIndex]?.[index];
    const samples: string[] = [];
    for (let row = headerIndex + 1; row < rows.length && samples.length < 2; row += 1) {
      const cell = rows[row]?.[index];
      if (cell !== null && cell !== undefined) samples.push(String(cell));
    }
    const label = `${columnLetter(index)}: ${header ?? 'ไม่มีหัวคอลัมน์'}`;
    return { index, label, samples, isEmpty: (header ?? null) === null && samples.length === 0 };
  }).filter(({ isEmpty }) => !isEmpty);
}
