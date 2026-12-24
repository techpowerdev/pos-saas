import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const files = ['biome.json', 'scripts/lint/constant-names.grit'];
let workDir: string;

function write(path: string, save: (target: string) => void): void {
  const target = join(workDir, path);
  mkdirSync(dirname(target), { recursive: true });
  save(target);
}

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), 'pos-naming-'));
  for (const file of files) write(file, (target) => copyFileSync(file, target));
});

afterAll(() => rmSync(workDir, { recursive: true, force: true }));

/** ตรวจด้วยค่าตั้งจริงของ repo ในโฟลเดอร์ชั่วคราว เพราะ Biome ไม่รายงานผลเมื่อรับโค้ดทาง stdin */
function lint(source: string, path = 'apps/api/src/selling/checkout.ts'): string {
  write(path, (target) => writeFileSync(target, `${source}\n`));
  const result = spawnSync(
    resolve('node_modules/.bin/biome'),
    ['lint', '--vcs-enabled=false', '--reporter=github', path],
    { cwd: workDir, encoding: 'utf8' },
  );
  const output = result.stdout + result.stderr;
  // กันชุดทดสอบผ่านเพราะ Biome ไม่ได้ตรวจไฟล์เลย
  if (output.includes('No files were processed')) throw new Error(output);
  return output;
}

describe('ตัวตรวจชื่อ', () => {
  it.each([
    ['const retryMs = 10_000;'],
    ["export const cachePrefix = 'pos-';"],
    ['const codePattern = /^[0-9]{8}$/;'],
    ['const hour = 60 * MINUTE;'],
    ['const billSql = `SELECT id\nFROM orders WHERE id = $1`;'],
    ['const limit: number = 5;'],
  ])('ไม่ยอมให้ %s', (source) => {
    expect(lint(source)).toContain('UPPER_SNAKE_CASE');
  });

  it.each([
    ['const RETRY_MS = 10_000;'],
    ['const billTotal = sumItems(items);'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: เป็นโค้ดตัวอย่างที่ส่งให้ตัวตรวจ
    ['const label = `${shop} ร้าน`;'],
    ['const formatBaht = (satang: number) => satang / 100;'],
    ['function run() { const limit = 5; return limit; }'],
    ['const run = () => { const limit = 5; return limit; };'],
    ['class Till { open() { const limit = 5; return limit; } }'],
  ])('ยอมให้ %s', (source) => {
    expect(lint(source)).not.toMatch(/UPPER_SNAKE_CASE|useNamingConvention/);
  });

  it('ข้อมูลตัวอย่างในชุดทดสอบใช้ camelCase ได้', () => {
    expect(lint('const water = 7;', 'tests/ui/sale.test.ts')).not.toContain('UPPER_SNAKE_CASE');
  });

  it.each([['let bill_total = 0;'], ['function sum_items() {}'], ['type billLine = string;']])(
    'ไม่ยอมให้ชื่อผิดแบบ %s',
    (source) => {
      expect(lint(source)).toContain('useNamingConvention');
    },
  );

  it('ไม่ยอมให้ชื่อไฟล์ TypeScript ผิดแบบ', () => {
    expect(lint('export {};', 'apps/api/src/selling/BillLine.ts')).toContain(
      'useFilenamingConvention',
    );
  });
});
