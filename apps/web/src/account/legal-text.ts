export type Span = { text: string; isBold: boolean };
export type Block =
  | { type: 'heading'; level: number; content: Span[] }
  | { type: 'paragraph'; content: Span[] }
  | { type: 'list'; items: Span[][] }
  | { type: 'table'; header: Span[][]; rows: Span[][][] };

const HEADING = /^(#{1,6})\s+(.+)$/;
const BULLET = /^[-*]\s+(.+)$/;
const RULE = /^(?:-{3,}|\*{3,}|_{3,})$/;
const SEPARATOR_CELL = /^:?-+:?$/;

/** ตัวหนาและเครื่องหมายที่ใส่ `\` นำหน้า อย่างอื่นแสดงตามที่พิมพ์ รวมถึงแท็ก HTML และลิงก์ */
export function parseSpans(line: string): Span[] {
  const spans: Span[] = [];
  const parts = line.split(/(\\[!-/:-@[-`{-~]|\*\*)/);
  // เครื่องหมายตัวหนาที่ไม่มีคู่คือข้อความธรรมดา
  const unpaired = parts.filter((part) => part === '**').length % 2 ? parts.lastIndexOf('**') : -1;
  let isBold = false;
  parts.forEach((part, index) => {
    if (part === '**' && index !== unpaired) {
      isBold = !isBold;
      return;
    }
    const text = index % 2 && part.startsWith('\\') ? part.slice(1) : part;
    const last = spans.at(-1);
    if (last?.isBold === isBold) last.text += text;
    else if (text) spans.push({ text, isBold });
  });
  return spans;
}

function splitCells(line: string): string[] {
  const inner = line.replace(/^\|/, '');
  const closed = /(?:^|[^\\])\|$/.test(inner) ? inner : `${inner} |`;
  return [...closed.matchAll(/((?:\\.|[^\\|])*)\|/g)].map(([, cell = '']) => cell.trim());
}

/** รองรับเฉพาะหัวข้อ ย่อหน้า ตัวหนา รายการ และตารางแบบ Markdown ทุกบรรทัดเป็นย่อหน้าของตัวเอง */
export function parseLegalText(text: string): Block[] {
  const lines = text.split('\n').map((line) => line.trim());
  const blocks: Block[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (!line || RULE.test(line)) continue;
    const [, marks, title] = HEADING.exec(line) ?? [];
    if (marks && title) {
      blocks.push({ type: 'heading', level: marks.length, content: parseSpans(title) });
      continue;
    }
    const item = BULLET.exec(line)?.[1];
    if (item) {
      const last = blocks.at(-1);
      if (last?.type === 'list' && lines[index - 1]) last.items.push(parseSpans(item));
      else blocks.push({ type: 'list', items: [parseSpans(item)] });
      continue;
    }
    const next = lines[index + 1] ?? '';
    const isTable =
      line.startsWith('|') &&
      next.startsWith('|') &&
      splitCells(next).every((cell) => SEPARATOR_CELL.test(cell));
    if (!isTable) {
      blocks.push({ type: 'paragraph', content: parseSpans(line) });
      continue;
    }
    const rows: string[][] = [];
    for (index += 2; lines[index]?.startsWith('|'); index += 1) {
      rows.push(splitCells(lines[index] ?? ''));
    }
    index -= 1;
    const header = splitCells(line);
    // หัวตารางแสดงคู่กับแถวเท่านั้น ตารางที่มีแต่หัวจึงต้องเป็นแถว
    if (rows.length === 0) rows.push(header.splice(0));
    // แถวที่มีช่องเกินหัวตารางต้องไม่หายไปเงียบ ๆ
    while (rows.some((row) => row.length > header.length)) header.push('');
    blocks.push({
      type: 'table',
      header: header.map(parseSpans),
      rows: rows.map((row) => header.map((_, column) => parseSpans(row[column] ?? ''))),
    });
  }
  return blocks;
}
