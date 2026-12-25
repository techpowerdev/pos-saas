const words = new Intl.Segmenter('th', { granularity: 'word' });
/** สระและวรรณยุกต์อยู่กลุ่มเดียวกับพยัญชนะ */
const characters = new Intl.Segmenter('th', { granularity: 'grapheme' });

/** ไม้ยมกและไปยาลอยู่กับคำข้างหน้าเสมอ รวมช่องว่างที่คั่น เช่น "อื่น ๆ" */
function splitWords(text: string): string[] {
  const pieces: string[] = [];
  for (const { segment } of words.segment(text)) {
    if (/^[ๆฯ]/.test(segment)) {
      const space = pieces.at(-1)?.trim() === '' ? pieces.pop() : '';
      pieces.push(`${pieces.pop() ?? ''}${space}${segment}`);
    } else pieces.push(segment);
  }
  return pieces;
}

/** สระหน้าอยู่กับพยัญชนะตัวถัดไป ตัวแบ่งของเบราว์เซอร์นับแยกกัน */
function splitCharacters(word: string): string[] {
  const pieces: string[] = [];
  for (const { segment } of characters.segment(word)) {
    if (/^[เแโใไ]$/.test(pieces.at(-1) ?? '')) pieces.push(`${pieces.pop()}${segment}`);
    else pieces.push(segment);
  }
  return pieces;
}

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
  for (const word of splitWords(text)) {
    if (add(word)) continue;
    breakLine();
    if (add(word)) continue;
    for (const character of splitCharacters(word)) {
      if (add(character)) continue;
      breakLine();
      line = character;
    }
  }
  breakLine();
  return lines.length > 0 ? lines : [''];
}
