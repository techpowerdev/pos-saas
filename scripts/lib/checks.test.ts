import { describe, expect, it } from 'vitest';
import { checkBoundaries } from './boundaries.ts';
import { buildIndex, checkDoc } from './docs.ts';
import { checkFileContent, checkFileName } from './files.ts';

describe('ขอบเขตของกลุ่ม', () => {
  const file = 'apps/api/src/selling/checkout.ts';

  it.each([
    ["import { x } from './cart.ts';"],
    ["import { x } from '../sync/index.ts';"],
    ["import { x } from '@pos/core';"],
    ["import { x } from 'fastify';"],
  ])('ยอมให้ %s', (source) => {
    expect(checkBoundaries(file, source)).toEqual([]);
  });

  it.each([
    ["import { x } from '../sync/push.ts';", 'ผ่าน index.ts'],
    ["export { x } from '../sync/push.ts';", 'ผ่าน index.ts'],
    ["const x = await import('../sync/push.ts');", 'ผ่าน index.ts'],
    ["import '../sync/push.ts';", 'ผ่าน index.ts'],
    ["import { x } from '../../../web/src/main.tsx';", 'ข้ามส่วน'],
    ["import { x } from '@pos/web';", 'เฉพาะ @pos/core'],
  ])('ไม่ยอมให้ %s', (source, reason) => {
    expect(checkBoundaries(file, source).join()).toContain(reason);
  });

  it('ไฟล์นอกกลุ่มก็ต้องเรียกผ่าน index.ts', () => {
    const source = "import { x } from './sync/push.ts';";
    expect(checkBoundaries('apps/api/src/main.ts', source)).toHaveLength(1);
  });

  it('core ห้ามผูกกับ Node', () => {
    const source = "import { readFileSync } from 'node:fs';";
    expect(checkBoundaries('packages/core/src/selling/vat.ts', source)).toHaveLength(1);
  });

  it('มีแค่ platform ที่ใช้ pg โดยตรงได้', () => {
    const source = "import { Pool } from 'pg';";
    expect(checkBoundaries(file, source).join()).toContain('withShop');
    expect(checkBoundaries('apps/api/src/platform/database.ts', source)).toEqual([]);
  });

  it('มีแค่ sync ที่ใช้ dexie โดยตรงได้', () => {
    const source = "import { Dexie } from 'dexie';";
    expect(checkBoundaries('apps/web/src/selling/cart.ts', source).join()).toContain('กลุ่ม sync');
    expect(checkBoundaries('apps/web/src/sync/database.ts', source)).toEqual([]);
  });

  it('มีแค่ account ที่เข้าถึงบัญชีและ token ได้', () => {
    const source = "import type { AuthDatabase } from '../platform/index.ts';";
    expect(checkBoundaries(file, source).join()).toContain('account');
    expect(checkBoundaries('apps/api/src/account/shops.ts', source)).toEqual([]);
  });

  it('มีเฉพาะกลุ่ม account ที่เห็นค่าสมาชิกของทุกร้าน', () => {
    const source = "import type { BillingDatabase } from '../platform/index.ts';";
    expect(checkBoundaries('apps/api/src/sync/pull.ts', source).join()).toContain('account');
    expect(checkBoundaries('apps/api/src/account/shops.ts', source)).toEqual([]);
  });

  it('ไม่รับกลุ่มที่ไม่ได้ตกลงไว้', () => {
    expect(checkBoundaries('apps/api/src/helpers/x.ts', '')).toHaveLength(1);
  });
});

describe('ไฟล์ใน repo', () => {
  it.each(['.env', 'apps/api/.env.local', 'evidence/a.png', 'run.log', 'backup.dump'])(
    'ไม่รับ %s',
    (path) => expect(checkFileName(path)).toHaveLength(1),
  );

  it.each(['.env.example', 'apps/web/public/icon.png', 'apps/api/src/main.ts'])('รับ %s', (path) =>
    expect(checkFileName(path)).toEqual([]),
  );

  it('จับลิงก์เอกสารวางแผนและ pull_request_target', () => {
    const link = ['https://claude.ai', 'artifact', 'abc'].join('/');
    expect(checkFileContent('README.md', link)).toHaveLength(1);
    const workflow = 'on:\n  pull_request_target:\n';
    expect(checkFileContent('.github/workflows/x.yml', workflow)).toHaveLength(1);
    expect(checkFileContent('CLAUDE.md', 'ห้ามใช้ pull_request_target')).toEqual([]);
  });
});

describe('เอกสารงาน', () => {
  const content = '# ส่งบิล\n\n- สถานะ: รอตรวจ\n';

  it('รับไฟล์ที่ชื่อและกลุ่มถูกต้อง', () => {
    expect(checkDoc({ path: 'docs/specs/sync/A4-sync-push.md', content })).toEqual([]);
    expect(checkDoc({ path: 'docs/adr/sync/A4-01-retry.md', content })).toEqual([]);
  });

  it.each([
    'docs/specs/A4-sync-push.md',
    'docs/specs/other/A4-sync-push.md',
    'docs/specs/sync/deep/A4-sync-push.md',
    'docs/specs/sync/push.md',
    'docs/adr/sync/A4-retry.md',
  ])('ไม่รับ %s', (path) => {
    expect(checkDoc({ path, content })).toHaveLength(1);
  });

  it('สารบัญเรียง spec ก่อน ADR และข้ามกลุ่มที่ว่าง', () => {
    const index = buildIndex([
      { path: 'docs/adr/sync/A4-01-retry.md', content: '# ลองใหม่\n- สถานะ: ยอมรับ' },
      { path: 'docs/specs/sync/A4-sync-push.md', content },
    ]);
    expect(index.indexOf('specs/sync/A4-sync-push.md')).toBeLessThan(
      index.indexOf('adr/sync/A4-01-retry.md'),
    );
    expect(index).not.toContain('(restaurant)');
  });
});
