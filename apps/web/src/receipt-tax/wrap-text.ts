const words = new Intl.Segmenter('th', { granularity: 'word' });
/** สระและวรรณยุกต์อยู่กลุ่มเดียวกับพยัญชนะ */
const characters = new Intl.Segmenter('th', { granularity: 'grapheme' });

/** ตัดบรรทัดที่ขอบคำ คำที่ยาวกว่าบรรทัดตัดระหว่างกลุ่มอักขระ ได้อย่างน้อยหนึ่งบรรทัดเสมอ */
export function wrapText(
  text: string,
  maxWidth: number,
  measure: (text: string) => number,
): string[] {
  const lines: string[] = [];
  let line = '';
  const add = (piece: string) => {
    if (measure((line + piece).trimEnd()) <= maxWidth) {
      line += piece;
      return true;
    }
    return false;
  };
  const breakLine = () => {
    if (line.trim()) lines.push(line.trim());
    line = '';
  };
  for (const { segment: word } of words.segment(text)) {
    if (add(word)) continue;
    breakLine();
    if (add(word)) continue;
    for (const { segment: character } of characters.segment(word)) {
      if (add(character)) continue;
      breakLine();
      line = character;
    }
  }
  breakLine();
  return lines.length > 0 ? lines : [''];
}
