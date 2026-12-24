import { createHash } from 'node:crypto';
import { toJsonNames } from '@pos/core';

const sortKeys = (_key: string, value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    : value;

/** ลายนิ้วมือของเนื้อหา ลำดับของช่องไม่มีผล */
export const hashContent = (content: object): string =>
  createHash('sha256').update(JSON.stringify(content, sortKeys)).digest('hex');

/** PostgreSQL เก็บอักขระ NUL และครึ่งตัวของ emoji ไม่ได้ */
const clean = (text: string) => text.replaceAll('\0', '\uFFFD').toWellFormed();

function cleanAll(value: unknown): unknown {
  if (typeof value === 'string') return clean(value);
  if (Array.isArray(value)) return value.map(cleanAll);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [clean(name), cleanAll(item)]),
  );
}

/** เนื้อหางานที่เก็บลง jsonb ได้เสมอ ชื่อช่องเป็น snake_case เหมือนที่ส่งมา */
export const toStoredPayload = (payload: unknown): string =>
  JSON.stringify(cleanAll(toJsonNames(payload)));
