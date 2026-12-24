/** ช่องที่เนื้อหาข้างในเป็นข้อมูล ไม่ใช่ชื่อช่องที่เรากำหนด จึงส่งต่อตามเดิม */
const dataFields = new Set(['modules', 'settings']);

const toSnake = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const toCamel = (name: string) =>
  // ชื่อที่ส่งมาผิดแบบต้องไม่ถูกรับเหมือนชื่อที่ถูก จึงแปลงให้เป็นชื่อที่ไม่มีใครรู้จัก
  /[A-Z]/.test(name)
    ? toSnake(name)
    : name.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());

function rename(value: unknown, convert: (name: string) => string): unknown {
  if (Array.isArray(value)) return value.map((item) => rename(item, convert));
  if (value === null || typeof value !== 'object') return value;
  // วันที่และชนิดอื่นที่แปลงเป็น JSON เองได้
  if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [
      convert(name),
      dataFields.has(name) ? item : rename(item, convert),
    ]),
  );
}

/** ชื่อในโค้ดเป็น camelCase ส่วน JSON ที่ส่งผ่าน API เป็น snake_case เรียกก่อนส่ง */
export const toJsonNames = (value: unknown): unknown => rename(value, toSnake);

/** เรียกหลังรับ JSON จาก API ก่อนตรวจด้วย schema */
export const fromJsonNames = (value: unknown): unknown => rename(value, toCamel);
