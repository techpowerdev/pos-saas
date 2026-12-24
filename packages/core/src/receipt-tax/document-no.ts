/** ชนิดเอกสารและตัวอักษรนำหน้าเลข (ADR T4-05) */
export const DOC_TYPE_LETTERS = {
  receipt: 'R',
  tax_abbreviated: 'A',
  tax_full: 'F',
  refund_slip: 'V',
  credit_note: 'C',
} as const;
export type DocType = keyof typeof DOC_TYPE_LETTERS;

const LETTER_COUNT = 26;
const CODE_OF_A = 65;
const MIN_DIGITS = 6;

/** ครั้งที่ 1 ได้ A ครั้งที่ 26 ได้ Z แล้วต่อด้วย AA จึงไม่มีเพดานและไม่ซ้ำ */
function installationLetters(installation: number): string {
  if (!Number.isSafeInteger(installation) || installation < 1) {
    throw new RangeError('ครั้งที่ติดตั้งต้องเป็นจำนวนเต็มตั้งแต่ 1');
  }
  let letters = '';
  for (let rest = installation; rest > 0; rest = Math.floor((rest - 1) / LETTER_COUNT)) {
    letters = String.fromCharCode(CODE_OF_A + ((rest - 1) % LETTER_COUNT)) + letters;
  }
  return letters;
}

/** ส่วนหน้าของเลขในชุดหนึ่ง เช่น `R01A` คือใบเสร็จของจุด 01 จากการติดตั้งครั้งแรก */
export const documentPrefix = (type: DocType, registerCode: string, installation: number) =>
  `${DOC_TYPE_LETTERS[type]}${registerCode}${installationLetters(installation)}`;

/** เลขเอกสารที่คนเห็น เช่น `R01A-000593` */
export const formatDocumentNo = (prefix: string, docNo: number) =>
  `${prefix}-${String(docNo).padStart(MIN_DIGITS, '0')}`;
