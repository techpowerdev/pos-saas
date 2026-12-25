import type { ReceiptLine, ReceiptStyle } from '@pos/core';
import { wrapText } from './wrap-text.ts';

/** จำนวนจุดที่พิมพ์ได้ต่อบรรทัด ที่ความละเอียด 8 จุดต่อมิลลิเมตร */
export const PAPER_DOTS = { '58': 384, '80': 576 } as const;
export type Paper = keyof typeof PAPER_DOTS;

type Look = { size: number; weight: 500 | 700; isCentered?: boolean; indent?: number };
/** ขนาดเป็นจุดบนกระดาษ ตัวหนังสือปกติสูง 3 มม. */
const LOOKS: Record<ReceiptStyle, Look> = {
  shop: { size: 34, weight: 700, isCentered: true },
  seller: { size: 20, weight: 500, isCentered: true },
  title: { size: 26, weight: 700, isCentered: true },
  queue: { size: 56, weight: 700, isCentered: true },
  note: { size: 24, weight: 500, isCentered: true },
  info: { size: 24, weight: 500 },
  item: { size: 24, weight: 500 },
  detail: { size: 21, weight: 500, indent: 22 },
  amount: { size: 24, weight: 500 },
  total: { size: 36, weight: 700 },
};
const FONT_FAMILY = '"Anuphan", "Noto Sans Thai", sans-serif';
const LINE_HEIGHT = 1.42;
/** ตำแหน่งเส้นฐานในบรรทัด เผื่อวรรณยุกต์ข้างบนและสระข้างล่าง */
const BASELINE = 0.74;
const GAP = 16;
/** ถ้าข้อความเหลือที่น้อยกว่านี้ ให้ค่าทางขวาลงบรรทัดใหม่ */
const MIN_TEXT_SHARE = 0.35;
const RULE_HEIGHT = 24;
const DASH = 7;
const DASH_STEP = 12;
/** ภาพยาวเกินที่เบราว์เซอร์วาดได้ถ้าบิลมีหลายร้อยรายการ จึงแบ่งเป็นช่วง */
const MAX_BAND_HEIGHT = 2000;
const BLACK_BELOW = 150;

type Text = { text: string; x: number; font: string };
type Row = { height: number; baseline: number; texts: Text[] } | 'rule';

const fontOf = ({ size, weight }: Look) => `${weight} ${size}px ${FONT_FAMILY}`;

function createCanvas(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('เบราว์เซอร์วาดภาพไม่ได้');
  return context;
}

/** รอฟอนต์ของแอปก่อน ไม่งั้นได้ฟอนต์ของเครื่องซึ่งกว้างไม่เท่ากัน */
async function loadFonts(lines: readonly ReceiptLine[]): Promise<void> {
  await Promise.all(
    lines.map((line) =>
      line.style === 'rule'
        ? null
        : document.fonts.load(fontOf(LOOKS[line.style]), `${line.text}${line.value ?? ''}`),
    ),
  );
}

function layOut(line: ReceiptLine, width: number, context: CanvasRenderingContext2D): Row[] {
  if (line.style === 'rule') return ['rule'];
  const look = LOOKS[line.style];
  const { size, isCentered = false, indent = 0 } = look;
  const font = fontOf(look);
  context.font = font;
  const measure = (text: string) => context.measureText(text).width;
  const height = Math.round(size * LINE_HEIGHT);
  const baseline = Math.round(height * BASELINE);
  const row = (...texts: Text[]): Row => ({ height, baseline, texts });
  const atRight = (text: string): Text => ({ text, x: width - measure(text), font });

  const { text, value } = line;
  const inner = width - indent;
  const besideValue = value === undefined ? inner : inner - measure(value) - GAP;
  const isBeside = besideValue >= inner * MIN_TEXT_SHARE || value === undefined;
  const rows = wrapText(text, isBeside ? besideValue : inner, measure).map((part, index) => {
    const x = isCentered ? Math.round((width - measure(part)) / 2) : indent;
    const right = isBeside && index === 0 && value !== undefined ? [atRight(value)] : [];
    return row({ text: part, x, font }, ...right);
  });
  if (isBeside || value === undefined) return rows;
  return [...rows, ...wrapText(value, inner, measure).map((part) => row(atRight(part)))];
}

const heightOf = (row: Row) => (row === 'rule' ? RULE_HEIGHT : row.height);

function splitBands(rows: readonly Row[]): Row[][] {
  const bands: Row[][] = [];
  let height = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    height += heightOf(row);
    if (height > MAX_BAND_HEIGHT) {
      bands.push([]);
      height = heightOf(row);
    }
    bands.at(-1)?.push(row);
  }
  return bands;
}

function drawBand(rows: readonly Row[], width: number): ImageData {
  const height = rows.reduce((total, row) => total + heightOf(row), 0);
  const context = createCanvas(width, height);
  context.fillStyle = 'white';
  context.fillRect(0, 0, width, height);
  context.fillStyle = 'black';
  let top = 0;
  for (const row of rows) {
    if (row === 'rule') {
      for (let x = 0; x + DASH <= width; x += DASH_STEP) context.fillRect(x, top + 10, DASH, 2);
    } else {
      for (const { text, x, font } of row.texts) {
        context.font = font;
        context.fillText(text, x, top + row.baseline);
      }
    }
    top += heightOf(row);
  }
  // เครื่องพิมพ์มีแต่จุดดำกับไม่พิมพ์ ตัดสินที่นี่ จอกับกระดาษจึงเหมือนกัน
  const image = context.getImageData(0, 0, width, height);
  const { data } = image;
  for (let index = 0; index < data.length; index += 4) {
    const red = data[index] ?? 0;
    const green = data[index + 1] ?? 0;
    const blue = data[index + 2] ?? 0;
    const color = 0.3 * red + 0.59 * green + 0.11 * blue < BLACK_BELOW ? 0 : 255;
    data[index] = color;
    data[index + 1] = color;
    data[index + 2] = color;
  }
  return image;
}

/** ภาพขาวดำของใบเสร็จ หนึ่งพิกเซลคือหนึ่งจุดบนกระดาษ แบ่งเป็นช่วงต่อกันจากบนลงล่าง */
export async function drawReceipt(
  lines: readonly ReceiptLine[],
  paper: Paper,
): Promise<ImageData[]> {
  await loadFonts(lines);
  const width = PAPER_DOTS[paper];
  const context = createCanvas(1, 1);
  const rows = lines.flatMap((line) => layOut(line, width, context));
  return splitBands(rows).map((band) => drawBand(band, width));
}
