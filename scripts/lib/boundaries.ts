import { posix } from 'node:path';
import { GROUPS } from './groups.ts';

const IMPORT_PATTERN = /(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])([^'"\n]+)\1/g;
const SOURCE_PATTERN = /^((?:apps|packages)\/[^/]+)\/src\/(.+)$/;

type Location = { part: string; group: string | undefined; rest: string };

function locate(path: string): Location | undefined {
  const match = SOURCE_PATTERN.exec(path);
  if (!match?.[1] || !match[2]) return undefined;
  const [first = '', ...rest] = match[2].split('/');
  return rest.length > 0
    ? { part: match[1], group: first, rest: rest.join('/') }
    : { part: match[1], group: undefined, rest: first };
}

/** ตรวจว่าโค้ดเรียกข้ามกลุ่มผ่าน index.ts เท่านั้น และ core ไม่ผูกกับ Node หรือเบราว์เซอร์ */
export function checkBoundaries(path: string, source: string): string[] {
  const from = locate(path);
  if (!from) return [];
  const problems: string[] = [];

  if (from.group !== undefined && !Object.hasOwn(GROUPS, from.group)) {
    problems.push(`${path}: ไม่มีกลุ่ม "${from.group}" ใน scripts/lib/groups.ts`);
  }

  const usesAuthDatabase = /\b(createAuthDatabase|AuthDatabase|withAuth)\b/.test(source);
  if (usesAuthDatabase && from.group && !['platform', 'account'].includes(from.group)) {
    problems.push(`${path}: มีเฉพาะกลุ่ม account ที่เข้าถึงบัญชีและ token ได้`);
  }

  const usesBilling = /\b(createBillingDatabase|BillingDatabase|withBilling)\b/.test(source);
  if (usesBilling && from.group && !['platform', 'account'].includes(from.group)) {
    problems.push(`${path}: มีเฉพาะกลุ่ม account ที่เข้าถึงค่าสมาชิกของทุกร้านได้`);
  }

  for (const [, , specifier = ''] of source.matchAll(IMPORT_PATTERN)) {
    if (!specifier.startsWith('.')) {
      if (specifier.startsWith('@pos/') && specifier !== '@pos/core') {
        problems.push(`${path}: เรียกข้ามส่วนได้เฉพาะ @pos/core ไม่ใช่ ${specifier}`);
      }
      if (specifier === 'pg' && from.group !== 'platform') {
        problems.push(`${path}: เข้าถึงข้อมูลร้านผ่าน withShop ของ platform เท่านั้น ไม่ใช่ pg โดยตรง`);
      }
      if (specifier === 'dexie' && from.group !== 'sync') {
        problems.push(`${path}: เข้าถึงข้อมูลในเครื่องผ่านกลุ่ม sync เท่านั้น ไม่ใช่ dexie โดยตรง`);
      }
      const isTest = /\.test\.tsx?$/.test(path);
      if (from.part === 'packages/core' && !isTest && specifier !== 'zod') {
        problems.push(`${path}: core ใช้ได้เฉพาะ zod ไม่ใช่ ${specifier}`);
      }
      continue;
    }
    const target = posix.join(posix.dirname(path), specifier);
    const to = locate(target);
    if (to?.part !== from.part) {
      problems.push(`${path}: ห้ามใช้ path ข้ามส่วน (${specifier}) ให้เรียกผ่าน @pos/core`);
    } else if (to.group !== undefined && to.group !== from.group && to.rest !== 'index.ts') {
      problems.push(`${path}: เรียกกลุ่ม ${to.group} ผ่าน index.ts เท่านั้น (${specifier})`);
    }
  }
  return problems;
}
