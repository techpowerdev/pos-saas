import { ZipWriter } from './zip-writer.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
/** วันที่ 1 ม.ค. 1970 ในระบบวันที่ของ Excel */
const UNIX_EPOCH_DAY = 25_569;
const MAX_CELL_LENGTH = 32_767;
const ROWS_PER_STEP = 500;

/** ลำดับตรงกับ `cellXfs` ใน `STYLES` */
const CELL_TYPES = [
  'text',
  'count',
  'quantity',
  'baht',
  'date',
  'time',
  'dateTime',
  'header',
  'amountHeader',
  'title',
] as const;
type CellType = (typeof CELL_TYPES)[number];
const STYLE_OF = Object.fromEntries(CELL_TYPES.map((type, index) => [type, index])) as Record<
  CellType,
  number
>;

/** `null` คือช่องว่าง วันที่และเวลาใช้ค่าจาก `dateValue` และ `timeValues` */
export type Cell = readonly [type: CellType, value: string | number] | null;
export type Sheet = {
  name: string;
  /** หน่วยเป็นจำนวนตัวอักษร */
  widths: readonly number[];
  /** ตรึงแถวแรกไว้ตอนเลื่อน */
  hasHeader: boolean;
  rows: Iterable<readonly Cell[]>;
};

export const dateValue = (date: string): number => Date.parse(date) / DAY_MS + UNIX_EPOCH_DAY;

/** Excel ไม่เก็บเขตเวลา จึงแปลงเป็นเวลาของร้านก่อน */
export function timeValues(timeZone: string): (iso: string) => number {
  const format = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' });
  const offsets = new Map<number, number>();
  const offsetAt = (ms: number) => {
    // จำไว้ทีละชั่วโมง เพราะถามเขตเวลาทุกบิลช้าบนมือถือ
    const hour = Math.floor(ms / 3_600_000);
    let offset = offsets.get(hour);
    if (offset === undefined) {
      const name = format.formatToParts(ms).find(({ type }) => type === 'timeZoneName')?.value;
      const [, sign, hours, minutes] = /GMT([+-])(\d\d):(\d\d)/.exec(name ?? '') ?? [];
      offset = (sign === '-' ? -1 : 1) * (Number(hours ?? 0) * 60 + Number(minutes ?? 0)) * 60_000;
      offsets.set(hour, offset);
    }
    return offset;
  };
  return (iso) => {
    const ms = Date.parse(iso);
    return (ms + offsetAt(ms)) / DAY_MS + UNIX_EPOCH_DAY;
  };
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
/** ตัดอักขระที่ XML ไม่รับ ซึ่งทำให้ Excel เปิดทั้งไฟล์ไม่ได้ */
const xmlText = (text: string) =>
  text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: อักขระควบคุมคือสิ่งที่ต้องตัด
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|\p{Cs}/gu, '')
    .slice(0, MAX_CELL_LENGTH)
    // การตัดความยาวอาจเหลือครึ่งตัวของอีโมจิ
    .replace(/\p{Cs}/gu, '')
    // Excel อ่าน _x0041_ เป็นตัวอักษร A
    .replace(/_(?=x[0-9a-f]{4}_)/gi, '_x005F_')
    .replace(/[&<>"]/g, (character) => ENTITIES[character] ?? '');

const letterOf = (index: number) => String.fromCharCode(65 + index);

function rowXml(cells: readonly Cell[], rowNumber: number): string {
  let xml = `<row r="${rowNumber}">`;
  for (const [index, cell] of cells.entries()) {
    if (!cell) continue;
    const [type, value] = cell;
    const at = `r="${letterOf(index)}${rowNumber}" s="${STYLE_OF[type]}"`;
    // ข้อความอยู่ใน inlineStr เสมอ ชื่อที่ขึ้นต้นด้วย = จึงไม่กลายเป็นสูตร
    xml +=
      typeof value === 'number'
        ? `<c ${at}><v>${value}</v></c>`
        : `<c ${at} t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
  }
  return `${xml}</row>`;
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const CONTENT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

const style = (numFmtId: number, rest = '') =>
  `<xf numFmtId="${numFmtId}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"${rest}/>`;
const header = (align: 'left' | 'right') =>
  `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="${align}"/></xf>`;
const STYLES = `${XML}<styleSheet xmlns="${MAIN}">
<numFmts count="3"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="hh:mm"/><numFmt numFmtId="166" formatCode="dd/mm/yyyy hh:mm"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE3EFEA"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${CELL_TYPES.length}">${[
  style(0),
  style(3),
  style(0),
  style(4),
  style(164),
  style(165),
  style(166),
  header('left'),
  header('right'),
  `<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>`,
].join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

const relationship = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="${OFFICE}/${type}" Target="${target}"/>`;

function workbookFiles(names: readonly string[]): Record<string, string> {
  const sheets = names.map(
    (name, index) => `<sheet name="${xmlText(name)}" sheetId="${index + 1}" r:id="s${index + 1}"/>`,
  );
  const types = names.map(
    (_, index) =>
      `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="${CONTENT}.worksheet+xml"/>`,
  );
  const links = names.map((_, index) =>
    relationship(`s${index + 1}`, 'worksheet', `worksheets/sheet${index + 1}.xml`),
  );
  return {
    '[Content_Types].xml': `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CONTENT}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${CONTENT}.styles+xml"/>${types.join('')}</Types>`,
    '_rels/.rels': `${XML}<Relationships xmlns="${PACKAGE}/relationships">${relationship('r1', 'officeDocument', 'xl/workbook.xml')}</Relationships>`,
    'xl/workbook.xml': `${XML}<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}"><sheets>${sheets.join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML}<Relationships xmlns="${PACKAGE}/relationships">${links.join('')}${relationship('styles', 'styles', 'styles.xml')}</Relationships>`,
    'xl/styles.xml': STYLES,
  };
}

function sheetStart({ widths, hasHeader }: Sheet, isFirst: boolean): string {
  const pane = hasHeader
    ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
    : '';
  const selected = isFirst ? ' tabSelected="1"' : '';
  const columns = widths.map(
    (width, index) =>
      `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`,
  );
  return `${XML}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"${selected}>${pane}</sheetView></sheetViews><cols>${columns.join('')}</cols><sheetData>`;
}

const nextTask = () => new Promise((resolve) => setTimeout(resolve));

/**
 * เขียนไฟล์ .xlsx ทีละช่วงแถว จอจึงไม่ค้างและไม่ต้องถือเนื้อหาทั้งไฟล์ในหน่วยความจำ
 * `null` คือถูกยกเลิกระหว่างทำ
 */
export async function writeXlsx(
  sheets: readonly Sheet[],
  isCancelled: () => boolean = () => false,
): Promise<Blob | null> {
  const zip = new ZipWriter();
  for (const [path, content] of Object.entries(workbookFiles(sheets.map(({ name }) => name)))) {
    const file = zip.start(path);
    file.push(content);
    file.end();
  }
  for (const [index, sheet] of sheets.entries()) {
    const file = zip.start(`xl/worksheets/sheet${index + 1}.xml`);
    file.push(sheetStart(sheet, index === 0));
    let rowNumber = 0;
    let waiting = '';
    for (const row of sheet.rows) {
      waiting += rowXml(row, ++rowNumber);
      if (rowNumber % ROWS_PER_STEP > 0) continue;
      file.push(waiting);
      waiting = '';
      await nextTask();
      if (isCancelled()) return null;
    }
    file.push(`${waiting}</sheetData></worksheet>`);
    file.end();
  }
  return zip.finish(`${CONTENT}.sheet`);
}
