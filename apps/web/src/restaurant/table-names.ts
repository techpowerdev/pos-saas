import { MAX_TABLES, tableNameKey } from '@pos/core';

export type TableRange = {
  /** คำนำหน้า เช่น "โต๊ะ" */
  prefix: string;
  /** ตามที่พิมพ์ ว่างคือไม่ใส่เลข */
  first: string;
  /** ตามที่พิมพ์ ว่างคือโต๊ะเดียว */
  last: string;
};

/** ชื่อโต๊ะทุกตัวในช่วง หรือข้อความบอกวิธีแก้ */
export function tableNames({ prefix, first, last }: TableRange): string[] | string {
  const start = prefix.trim();
  if (first === '') {
    if (last !== '') return 'ใส่เลขแรกด้วย';
    return start === '' ? 'ใส่ชื่อหรือเลขโต๊ะ' : [start];
  }
  const from = Number(first);
  const to = last === '' ? from : Number(last);
  if (to < from) return 'เลขสุดท้ายต้องไม่น้อยกว่าเลขแรก';
  const count = to - from + 1;
  if (count > MAX_TABLES) return `เพิ่มได้ครั้งละไม่เกิน ${MAX_TABLES} โต๊ะ`;
  return Array.from({ length: count }, (_, index) => `${start} ${from + index}`.trim());
}

/** เลขถัดจากโต๊ะที่เลขมากที่สุดของคำนำหน้านี้ */
export function nextTableNumber(prefix: string, names: readonly string[]): number {
  const start = tableNameKey(prefix);
  const numbers = names.map(tableNameKey).flatMap((name) => {
    const rest = name.startsWith(start) ? name.slice(start.length) : '';
    return /^\d{1,4}$/.test(rest) ? [Number(rest)] : [];
  });
  return Math.max(0, ...numbers) + 1;
}
