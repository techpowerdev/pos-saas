import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const src = fileURLToPath(new URL('..', import.meta.url));
/** ไฟล์ที่ใช้นาฬิกาเครื่องได้ เพราะแค่นับระยะเวลาในเครื่อง ไม่ได้ลงเวลาในบิลหรืองานที่ส่ง */
const COUNTS_ONLY = [
  'contact.ts',
  'membership.ts',
  'queue.ts',
  'sale-clock.ts',
  'shop-data.ts',
].map((name) => join('sync', name));

it('เวลาในบิล กะ คืนเงิน โต๊ะ และสต๊อก ไม่ได้มาจากนาฬิกาเครื่องตรง ๆ', () => {
  const files = ['catalog', 'receipt-tax', 'restaurant', 'selling', 'shift-report', 'sync']
    .flatMap((group) =>
      readdirSync(join(src, group), { recursive: true }).map((name) => join(group, String(name))),
    )
    .filter((file) => /(?<!\.test)\.tsx?$/.test(file) && !COUNTS_ONLY.includes(file));
  expect(files.length).toBeGreaterThan(50);
  const direct = files.filter((file) =>
    /new Date\(\)|Date\.now\b/.test(readFileSync(join(src, file), 'utf8')),
  );
  expect(direct).toEqual([]);
});
