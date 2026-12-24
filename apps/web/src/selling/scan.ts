/** เครื่องสแกนส่งตัวอักษรถี่กว่าคนพิมพ์มาก */
const maxGapMs = 50;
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

/** อ่านปุ่มที่กดเข้ามา แล้วคืนรหัสเมื่อเป็นการสแกน */
export function createKeyReader() {
  let text = '';
  let lastTime = Number.NEGATIVE_INFINITY;
  const startsAt = (time: number) => text === '' || time - lastTime > maxGapMs;
  return {
    /** ปุ่มที่กดเวลานี้เริ่มข้อความชุดใหม่หรือไม่ */
    startsAt,
    press(event: KeyPress, time: number): string | null {
      const fresh = startsAt(time);
      if (event.key === 'Shift') return null;
      if (event.key === 'Enter' || event.key === 'Tab') {
        const code = !fresh && text.length >= minLength ? text : null;
        text = '';
        return code;
      }
      const character = scanCharacter(event);
      if (character === null) text = '';
      else text = fresh ? character : text + character;
      lastTime = time;
      return null;
    },
  };
}

/** คืนเฉพาะรหัสที่เพิ่งเข้ามาในภาพ ถือสินค้าค้างไว้จึงไม่ถูกนับซ้ำ */
export function createHoldGuard() {
  const lastSeen = new Map<string, number>();
  return (codes: readonly string[], time: number): string[] =>
    [...new Set(codes)].filter((code) => {
      const seen = lastSeen.get(code);
      lastSeen.set(code, time);
      return seen === undefined || time - seen > releaseMs;
    });
}
