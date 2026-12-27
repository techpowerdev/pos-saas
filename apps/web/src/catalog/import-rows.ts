import {
  barcodeKey,
  type Catalog,
  createCategorySchema,
  createProductMatcher,
  MAX_CATEGORIES,
  MAX_IMPORT_BARCODES,
  MAX_PRODUCTS,
  nameKey,
  type ProductImport,
  parseQuantity,
  type SameBy,
  typedNumber,
} from '@pos/core';
import {
  checkDraft,
  type DraftErrors,
  EMPTY_DRAFT,
  type FormValues,
  PIECE_UNIT,
  quantityError,
  WEIGHT_UNIT,
} from './draft.ts';
import { type Columns, IMPORT_FIELDS, type ImportField } from './import-columns.ts';
import type { Cell, Sheet } from './import-file.ts';

/** ข้อความของหนึ่งแถว ช่องที่ไม่มีในไฟล์เป็นข้อความว่าง */
export type RowText = Record<ImportField, string>;
export type RowErrors = Partial<Record<ImportField, string>>;

type Row = { number: number; text: RowText };
export type InvalidRow = Row & { errors: RowErrors };
export type FreshRow = Row & {
  values: FormValues;
  /** `null` คือไม่รู้ยอด */
  openingMilli: number | null;
  categoryName: string | null;
};
export type ExistingRow = Row & { sameAs: string };

export type ImportCheck = {
  fresh: FreshRow[];
  existing: ExistingRow[];
  invalid: InvalidRow[];
  /** แถวใน `fresh` ที่บาร์โค้ดอาจขาดเลข 0 ข้างหน้า */
  shortBarcodes: FreshRow[];
  newCategories: string[];
  /** นำเข้าไม่ได้ทั้งชุด */
  limitError: string | null;
};

type CheckInput = {
  sheet: Sheet;
  /** แถวหัวตาราง นับจาก 0 */
  headerIndex: number;
  columns: Columns;
  catalog: Pick<Catalog, 'products' | 'categories' | 'vatRegistered'>;
  /** ค่าที่ผู้ใช้แก้บนจอ ตามเลขแถว */
  edits: ReadonlyMap<number, RowText>;
  /** แถวที่ผู้ใช้เลือกไม่นำเข้า */
  skipped: ReadonlySet<number>;
  /** ที่นำเข้าไปแล้วจากไฟล์นี้ ตามเลขแถว คู่กับรหัสสินค้า */
  imported: ReadonlyMap<number, string>;
};

/** Excel เก็บเลขได้ 15 หลัก เกินนั้นเลขท้ายหายไปแล้ว */
const MAX_EXACT = 1e15;
const LOST_DIGITS = /^\d+(\.\d+)?e\+\d+$|^\d+\.\d+e\d+$/i;
/** เช่น 8850000000017.5 ที่มาจากสูตรหรือพิมพ์ผิด สแกนแล้วไม่มีทางตรง */
const DECIMAL_NUMBER = /^\d*\.\d+$/;
/** UPC และ EAN-8 ที่ถูกตัดเลข 0 ข้างหน้าหนึ่งตัว */
const SHORT_LENGTHS = new Set([7, 11]);

const WEIGHT_UNITS = new Set(['กก', 'กิโล', 'กิโลกรัม', 'kg', 'kgs', 'kilogram']);
const VAT_WORDS = new Map<string, FormValues['taxCategory']>([
  ...['', 'มี', 'มีvat', 'vat', '7', '7%'].map((word) => [word, 'vat'] as const),
  ...['ยกเว้น', 'ยกเว้นvat', 'ไม่มี', 'ไม่มีvat', 'exempt', '0', '0%'].map(
    (word) => [word, 'exempt'] as const,
  ),
]);
const wordKey = (text: string) => text.normalize('NFC').toLowerCase().replace(/\s+/g, '');
/** `undefined` คือคำที่ไม่รู้จัก */
export const parseVat = (text: string) => VAT_WORDS.get(wordKey(text));

/** เช่น "฿65", "65 บาท" และ "65.-" */
const MONEY_SIGNS = /^\s*฿\s*(?=\d)|(?<=\d)\s*(บาท|฿|baht|thb|\.-)\s*$/gi;

function textOf(field: ImportField, cell: Cell | undefined): string {
  if (cell === null || cell === undefined) return '';
  const isMoney = field === 'price' || field === 'cost';
  if (typeof cell === 'string') return isMoney ? cell.replace(MONEY_SIGNS, '') : cell;
  if (isMoney) return typedNumber(cell, 2);
  if (field === 'stock') return typedNumber(cell, 3);
  // ช่องที่ตั้งเป็นเปอร์เซ็นต์ใน Excel เก็บ 7% เป็น 0.07
  if (field === 'vat' && cell > 0 && cell < 1) return `${typedNumber(cell * 100, 2)}%`;
  return cell >= MAX_EXACT ? cell.toExponential() : String(cell);
}

function readRow(cells: readonly Cell[], columns: Columns): RowText {
  const text = (field: ImportField) => {
    const column = columns[field];
    return column === undefined ? '' : textOf(field, cells[column]);
  };
  return Object.fromEntries(IMPORT_FIELDS.map((field) => [field, text(field)])) as RowText;
}

const SAME_BY: Record<SameBy, { field: ImportField; label: string }> = {
  barcode: { field: 'barcode', label: 'บาร์โค้ด' },
  sku: { field: 'sku', label: 'รหัสสินค้า' },
  name: { field: 'name', label: 'ชื่อ' },
};
const FIELD_OF: Partial<Record<keyof FormValues, ImportField>> = {
  name: 'name',
  priceSatang: 'price',
  costSatang: 'cost',
  sku: 'sku',
  barcodes: 'barcode',
  unitName: 'unit',
};
const LOST_DIGITS_ERROR = 'Excel ตัดเลขท้ายทิ้งไปแล้ว ใส่เลขเต็มจากตัวสินค้า';
const DECIMAL_ERROR = 'บาร์โค้ดมีจุดทศนิยม ใส่เลขตามตัวสินค้า';

/** บาร์โค้ดบางแบบมี / หรือช่องว่างในเลข จึงแยกที่สองตัวนี้เฉพาะเมื่อทุกส่วนเป็นเลขยาว */
const LONG_NUMBERS = /^\d{8,}([\s/]+\d{8,})+$/;
const barcodesOf = ({ barcode }: RowText) =>
  barcode
    .split(/[,;\n]/)
    // เครื่องหมาย ' หน้าเลขคือวิธีบอก Excel ว่าเป็นข้อความ
    .map((code) => code.trim().replace(/^'/, ''))
    .flatMap((code) => (LONG_NUMBERS.test(code) ? code.split(/[\s/]+/) : [code]))
    .filter((code) => code !== '');
const identityOf = (text: RowText) => ({
  name: text.name,
  sku: text.sku.trim() || null,
  barcodes: barcodesOf(text),
});

/** ตรวจหนึ่งแถวโดยไม่ดูแถวอื่น ด้วยกติกาและข้อความเดียวกับหน้าแก้สินค้า */
function checkRow(row: Row, vatRegistered: boolean): FreshRow | InvalidRow {
  const { text } = row;
  const byWeight = WEIGHT_UNITS.has(wordKey(text.unit).replaceAll('.', ''));
  const sellBy = byWeight ? 'weight' : 'piece';
  const hasStock = text.stock.trim() !== '';
  const openingMilli = hasStock ? parseQuantity(text.stock, sellBy) : null;
  const taxCategory = vatRegistered ? parseVat(text.vat) : 'vat';
  const { values, errors: found = {} } = checkDraft(
    {
      ...EMPTY_DRAFT,
      ...identityOf(text),
      sku: text.sku,
      price: text.price,
      cost: text.cost,
      sellBy,
      unitName: byWeight ? WEIGHT_UNIT : text.unit.trim() || PIECE_UNIT,
      taxCategory: taxCategory ?? 'vat',
      trackStock: hasStock,
    },
    false,
  );

  const errors: RowErrors = {};
  for (const [key, message] of Object.entries(found) as [keyof DraftErrors, string][]) {
    const field = FIELD_OF[key];
    if (field) errors[field] = message;
  }
  if (text.price.trim() === '') errors.price = 'ไม่มีราคาขาย';
  const barcodeKeys = barcodesOf(text).map(barcodeKey);
  if (new Set(barcodeKeys).size < barcodeKeys.length) errors.barcode = 'ใส่บาร์โค้ดเดียวกันซ้ำ';
  if (barcodesOf(text).some((code) => LOST_DIGITS.test(code))) errors.barcode = LOST_DIGITS_ERROR;
  if (barcodesOf(text).some((code) => DECIMAL_NUMBER.test(code))) errors.barcode = DECIMAL_ERROR;
  if (LOST_DIGITS.test(text.sku.trim())) errors.sku = LOST_DIGITS_ERROR;
  if (hasStock && openingMilli === null) errors.stock = quantityError(sellBy);
  if (!taxCategory) errors.vat = 'เลือกว่ามี VAT หรือยกเว้น';
  let categoryName: string | null = null;
  if (text.category.trim() !== '') {
    const name = createCategorySchema.shape.name.safeParse(text.category);
    if (name.success) categoryName = name.data;
    else errors.category = name.error.issues[0]?.message ?? '';
  }
  if (!values || Object.keys(errors).length > 0) return { ...row, errors };
  return { ...row, values, openingMilli, categoryName };
}

const isBlank = (text: RowText) => IMPORT_FIELDS.every((field) => text[field].trim() === '');

/** แถวใต้หัวตารางที่มีค่าในช่องที่จับคู่ไว้ เลขแถวตรงกับที่เห็นใน Excel */
export function readRows({
  sheet,
  headerIndex,
  columns,
}: Pick<CheckInput, 'sheet' | 'headerIndex' | 'columns'>): Row[] {
  return sheet.rows
    .map((cells, index) => ({ number: index + 1, text: readRow(cells, columns) }))
    .slice(headerIndex + 1)
    .filter(({ text }) => !isBlank(text));
}

/** แยกว่าแถวไหนเข้าได้ ข้าม หรือต้องแก้ โดยยังไม่บันทึกอะไร */
export function checkRows(input: CheckInput): ImportCheck {
  const { sheet, columns, catalog, edits, skipped, imported } = input;
  const fresh: FreshRow[] = [];
  const existing: ExistingRow[] = [];
  const invalid: InvalidRow[] = [];
  const shortBarcodes: FreshRow[] = [];

  const importedIds = new Set(imported.values());
  const inShop = createProductMatcher();
  for (const product of catalog.products) if (!importedIds.has(product.id)) inShop.add(product);
  const inFile = createProductMatcher<ReturnType<typeof identityOf> & { number: number }>();

  for (const { number, text: original } of readRows(input)) {
    if (skipped.has(number)) continue;
    const text = edits.get(number) ?? original;
    const identity = { ...identityOf(text), number };
    if (imported.has(number)) {
      inFile.add(identity);
      continue;
    }
    // ดูก่อนว่ามีแล้วหรือไม่ แถวที่จะข้ามอยู่แล้วไม่ต้องให้แก้
    const saved = inShop.find(identity);
    if (saved) {
      existing.push({ number, text, sameAs: saved.product.name });
      continue;
    }
    const row = checkRow({ number, text }, catalog.vatRegistered);
    const earlier = inFile.find(identity);
    if (earlier) {
      const { field, label } = SAME_BY[earlier.by];
      const { number: at, name } = earlier.product;
      const errors = { [field]: `${label}ซ้ำกับแถว ${at} ${name}` };
      invalid.push({
        number,
        text,
        errors: 'errors' in row ? { ...row.errors, ...errors } : errors,
      });
      continue;
    }
    if ('errors' in row) {
      invalid.push(row);
      continue;
    }
    inFile.add(identity);
    fresh.push(row);
    const cell = columns.barcode === undefined ? null : sheet.rows[number - 1]?.[columns.barcode];
    if (typeof cell === 'number' && SHORT_LENGTHS.has(text.barcode.length) && !edits.has(number)) {
      shortBarcodes.push(row);
    }
  }

  const known = new Set(catalog.categories.map(({ name }) => nameKey(name)));
  const added = new Map<string, string>();
  for (const { categoryName } of fresh) {
    if (categoryName === null) continue;
    const key = nameKey(categoryName);
    if (!known.has(key) && !added.has(key)) added.set(key, categoryName);
  }
  const newCategories = [...added.values()];
  const limitError = limitErrorOf(catalog, fresh, newCategories.length);
  return { fresh, existing, invalid, shortBarcodes, newCategories, limitError };
}

const count = (value: number) => value.toLocaleString('en');

function limitErrorOf(
  { products, categories }: CheckInput['catalog'],
  fresh: readonly FreshRow[],
  newCategories: number,
): string | null {
  const extraProducts = products.length + fresh.length - MAX_PRODUCTS;
  if (extraProducts > 0) {
    return `ร้านมีสินค้าได้ไม่เกิน ${count(MAX_PRODUCTS)} ตัว ชุดนี้เกินไป ${count(extraProducts)} ตัว ลบแถวที่ไม่ใช้ออกจากไฟล์แล้วเลือกใหม่`;
  }
  const extraCategories = categories.length + newCategories - MAX_CATEGORIES;
  if (extraCategories > 0) {
    return `ร้านมีหมวดได้ไม่เกิน ${MAX_CATEGORIES} หมวด ชุดนี้เกินไป ${count(extraCategories)} หมวด ตรวจว่าจับคู่ช่องหมวดถูกคอลัมน์`;
  }
  const barcodes = fresh.reduce((total, { values }) => total + values.barcodes.length, 0);
  if (barcodes > MAX_IMPORT_BARCODES) {
    return `นำเข้าได้ครั้งละไม่เกิน ${count(MAX_IMPORT_BARCODES)} บาร์โค้ด ชุดนี้มี ${count(barcodes)} แบ่งเป็นสองไฟล์แล้วนำเข้าทีละไฟล์`;
  }
  return null;
}

/** ชุดที่ส่งได้ สร้างรหัสครั้งเดียวแล้วใช้ชุดเดิมจนรู้ผล */
export function buildImport(
  { fresh, newCategories }: Pick<ImportCheck, 'fresh' | 'newCategories'>,
  savedCategories: Catalog['categories'],
): ProductImport {
  const categories = newCategories.map((name) => ({ id: crypto.randomUUID() as string, name }));
  const idOf = new Map(
    [...savedCategories, ...categories].map(({ id, name }) => [nameKey(name), id]),
  );
  return {
    id: crypto.randomUUID(),
    source: 'excel',
    categories,
    modifierGroups: [],
    products: fresh.map(({ values, openingMilli, categoryName }) => {
      const { lowStockMilli: _lowStock, ...product } = values;
      const categoryId = categoryName === null ? null : (idOf.get(nameKey(categoryName)) ?? null);
      return { ...product, id: crypto.randomUUID(), categoryId, openingMilli };
    }),
  };
}
