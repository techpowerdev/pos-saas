/**
 * ในช่องพิมพ์ต้องแยกเครื่องสแกนจากคนด้วยความถี่ นอกช่องพิมพ์ไม่มีใครพิมพ์ จึงรอเครื่องที่ส่งช้าได้นานกว่า
 */
const FIELD_GAP_MS = 50;
const PAGE_GAP_MS = 300;
/** ตัวอักษรที่มาช้ากว่าเพดานข้างบนแต่ยังไม่เกินเท่านี้ ถือว่าเป็นรหัสเดียวกันที่ขาดช่วง */
const SETTLE_MS = 1000;
/** เครื่องสแกนบางรุ่นส่ง Enter สองครั้ง ครั้งหลังต้องไม่กดปุ่มที่โฟกัสอยู่ */
const EXTRA_END_MS = 300;
const MIN_LENGTH = 4;
/** กล้องอาจอ่านพลาดบางภาพ จึงถือว่าเอาสินค้าออกแล้วเมื่อไม่เห็นนานเท่านี้ */
const RELEASE_MS = 1500;

export type KeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey'>;

const PUNCTUATION: Record<string, string> = { Minus: '-', Period: '.', Slash: '/', Space: ' ' };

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
  return ascii ? key : (PUNCTUATION[code] ?? key);
}

/** `incomplete` คือรหัสที่ขาดช่วงหรือสั้นเกินไป ห้ามเดาจากส่วนที่เหลือ และ `ignore` คือ Enter ที่เกินมา */
export type KeyResult = { code: string } | 'incomplete' | 'ignore' | null;

/** อ่านปุ่มที่กดเข้ามา แล้วคืนรหัสเมื่อเป็นการสแกน คืน `null` เมื่อเป็นการพิมพ์ของคน */
export function createKeyReader() {
  let text = '';
  let isBroken = false;
  let lastTime = Number.NEGATIVE_INFINITY;
  let endedAt = Number.NEGATIVE_INFINITY;
  const isLate = (time: number, inField: boolean) =>
    time - lastTime > (inField ? FIELD_GAP_MS : PAGE_GAP_MS);
  // ในช่องพิมพ์ ตัวเดียวที่ห่างจากตัวถัดไปคือคนพิมพ์ ไม่ใช่รหัสที่ขาดช่วง
  const isNew = (time: number, inField: boolean) =>
    text === '' ||
    time - lastTime > SETTLE_MS ||
    (inField && text.length === 1 && isLate(time, inField));

  const finish = (time: number, inField: boolean): KeyResult => {
    if (text === '' && time - endedAt <= EXTRA_END_MS) return 'ignore';
    if (isNew(time, inField)) return null;
    const isLateEnd = isLate(time, inField);
    if (inField && (isLateEnd || text.length < MIN_LENGTH)) return null;
    endedAt = time;
    return isLateEnd || isBroken || text.length < MIN_LENGTH ? 'incomplete' : { code: text };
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
      // รหัสไม่ขึ้นต้นด้วยช่องว่าง นอกช่องพิมพ์คือคนกดปุ่มด้วยแป้นพิมพ์
      if (character === ' ' && !inField && isNew(time, inField)) return null;
      if (character === null) text = '';
      else if (isNew(time, inField)) {
        text = character;
        isBroken = false;
      } else if (isLate(time, inField)) {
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
 * `after-current` รอให้ของเดิมออกจากภาพก่อน หน้าต่างที่รอคนอ่านจึงไม่ถูกของที่อยู่ข้างกันปิด
 * `paused` ไม่รับรหัสใหม่เลย รหัสที่ยังไม่รับได้คิวเมื่อเลิกพัก
 */
export type CameraMode = 'normal' | 'after-current' | 'paused';

export function createHoldGuard() {
  const lastSeen = new Map<string, number>();
  return (codes: readonly string[], time: number, mode: CameraMode): string | null => {
    for (const [code, seen] of lastSeen) if (time - seen > RELEASE_MS) lastSeen.delete(code);
    for (const code of codes) if (lastSeen.has(code)) lastSeen.set(code, time);
    const next = codes.find((code) => !lastSeen.has(code));
    if (next === undefined || mode === 'paused') return null;
    if (mode === 'after-current' && lastSeen.size > 0) return null;
    lastSeen.set(next, time);
    return next;
  };
}
