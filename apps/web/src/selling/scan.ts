/**
 * ในช่องพิมพ์ต้องแยกเครื่องสแกนจากคนด้วยความถี่ นอกช่องพิมพ์ไม่มีใครพิมพ์ จึงรอเครื่องที่ส่งช้าได้นานกว่า
 * ตัวอักษรที่มาช้ากว่า `gapMs` แต่ยังไม่เกิน `settleMs` ถือว่าเป็นรหัสเดียวกันที่ขาดช่วง
 */
const limits = {
  field: { gapMs: 50, settleMs: 300 },
  page: { gapMs: 300, settleMs: 1000 },
};
/** เครื่องสแกนบางรุ่นส่ง Enter สองครั้ง ครั้งหลังต้องไม่กดปุ่มที่โฟกัสอยู่ */
const extraEndMs = 300;
const minLength = 4;
/** กล้องอาจอ่านพลาดบางภาพ จึงถือว่าเอาสินค้าออกแล้วเมื่อไม่เห็นนานเท่านี้ */
const releaseMs = 1500;

export type KeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey'>;

const punctuation: Record<string, string> = { Minus: '-', Period: '.', Slash: '/', Space: ' ' };

/**
 * ตัวอักษรที่เครื่องสแกนตั้งใจส่ง คืน `null` เมื่อไม่ใช่ตัวอักษร
 * ใช้ตำแหน่งปุ่มก่อน เพราะถ้าแป้นพิมพ์เป็นภาษาไทย เลข 1 จะมาเป็น "ๅ"
 */
export function scanCharacter({ key, code, shiftKey }: KeyPress): string | null {
  if (key.length !== 1) return null;
  const ascii = /^[ -~]$/.test(key);
  const [, kind, position = ''] = /^(Digit|Numpad|Key)([0-9A-Z])$/.exec(code) ?? [];
  if (kind === 'Key') {
    if (/^[a-z]$/i.test(key)) return key;
    return shiftKey ? position : position.toLowerCase();
  }
  if (kind) return shiftKey && ascii ? key : position;
  return ascii ? key : (punctuation[code] ?? key);
}

/** `incomplete` คือรหัสที่ขาดช่วงหรือสั้นเกินไป ห้ามเดาจากส่วนที่เหลือ และ `ignore` คือ Enter ที่เกินมา */
export type KeyResult = { code: string } | 'incomplete' | 'ignore' | null;

/** อ่านปุ่มที่กดเข้ามา แล้วคืนรหัสเมื่อเป็นการสแกน คืน `null` เมื่อเป็นการพิมพ์ของคน */
export function createKeyReader() {
  let text = '';
  let isBroken = false;
  let lastTime = Number.NEGATIVE_INFINITY;
  let endedAt = Number.NEGATIVE_INFINITY;
  const isNew = (time: number, inField: boolean) =>
    text === '' || time - lastTime > limits[inField ? 'field' : 'page'].settleMs;

  const finish = (time: number, inField: boolean): KeyResult => {
    if (text === '' && time - endedAt <= extraEndMs) return 'ignore';
    if (isNew(time, inField)) return null;
    const isLate = time - lastTime > limits[inField ? 'field' : 'page'].gapMs;
    if (inField && (isLate || text.length < minLength)) return null;
    endedAt = time;
    return isLate || isBroken || text.length < minLength ? 'incomplete' : { code: text };
  };

  return {
    /** ปุ่มที่กดเวลานี้เริ่มข้อความชุดใหม่หรือไม่ */
    isNew,
    press(event: KeyPress, time: number, inField: boolean): KeyResult {
      if (event.key === 'Shift') return null;
      if (event.key === 'Enter' || event.key === 'Tab') {
        const result = finish(time, inField);
        text = '';
        return result;
      }
      const character = scanCharacter(event);
      if (character === null) text = '';
      else if (isNew(time, inField)) {
        text = character;
        isBroken = false;
      } else if (time - lastTime > limits[inField ? 'field' : 'page'].gapMs) {
        text = character;
        isBroken = true;
      } else text += character;
      lastTime = time;
      return null;
    },
  };
}

/**
 * คืนรหัสที่เพิ่งเข้ามาในภาพทีละรหัส ถือสินค้าค้างไว้จึงไม่ถูกนับซ้ำ รหัสอื่นในภาพเดียวกันได้คิวในภาพถัดไป
 * เมื่อ `isBusy` (มีหน้าต่างรอคนอ่าน) รอให้ของเดิมออกจากภาพก่อน หน้าต่างจึงไม่ถูกของที่อยู่ข้างกันปิด
 */
export function createHoldGuard() {
  const lastSeen = new Map<string, number>();
  return (codes: readonly string[], time: number, isBusy: boolean): string | null => {
    for (const [code, seen] of lastSeen) if (time - seen > releaseMs) lastSeen.delete(code);
    for (const code of codes) if (lastSeen.has(code)) lastSeen.set(code, time);
    const next = codes.find((code) => !lastSeen.has(code));
    if (next === undefined || (isBusy && lastSeen.size > 0)) return null;
    lastSeen.set(next, time);
    return next;
  };
}
