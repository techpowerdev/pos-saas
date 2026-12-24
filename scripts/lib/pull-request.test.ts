import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { checkPullRequest, type PullRequest } from './pull-request.ts';

const body = `## ผลตามเกณฑ์

| เกณฑ์ | ผล | หลักฐาน |
|---|---|---|
| ส่งซ้ำไม่เกิดบิลซ้ำ | ผ่าน | push.test.ts |

## วิธีลอง

1. ปิดเน็ตแล้วขาย

## ยังไม่ได้ทดสอบ

เครื่องจริง

## จุดที่ต่างจาก spec

ไม่มี
`;

const valid: PullRequest = {
  title: 'feat(sync): ส่งบิลขึ้นเซิร์ฟเวอร์ [A4]',
  body,
  base: 'develop',
  head: 'feat/A4-sync-push',
  labels: [],
  changedFiles: ['apps/api/src/sync/push.ts'],
  repoFiles: ['docs/specs/sync/A4-sync-push.md'],
};
const check = (change: Partial<PullRequest>) => checkPullRequest({ ...valid, ...change });

it('PR ที่กรอกครบผ่าน แม้ GitHub ส่งขึ้นบรรทัดแบบ CRLF', () => {
  expect(check({})).toEqual([]);
  expect(check({ body: body.replaceAll('\n', '\r\n') })).toEqual([]);
});

it('แบบฟอร์มเปล่าไม่ผ่าน', () => {
  const template = readFileSync('.github/pull_request_template.md', 'utf8');
  expect(check({ body: template }).length).toBeGreaterThanOrEqual(4);
});

it('ช่องหลักฐานว่างไม่ผ่าน', () => {
  expect(check({ body: body.replace('push.test.ts', '') })).toHaveLength(1);
});

it.each(['ส่งบิล', 'feat: ส่งบิล [A4]', 'feat(other): ส่งบิล [A4]', 'feat(sync): ส่งบิล'])(
  'ชื่อ "%s" ไม่ผ่าน',
  (title) => expect(check({ title }).join()).toContain('ชื่อ PR'),
);

it('แก้โค้ดต้องมี spec ของงานนั้น แต่แก้เอกสารอย่างเดียวไม่ต้อง', () => {
  expect(check({ repoFiles: ['docs/specs/sync/A41-other.md'] })).toHaveLength(1);
  expect(check({ repoFiles: [], changedFiles: ['docs/README.md'] })).toEqual([]);
});

it('งานระดับเขียวไม่ต้องกรอกแบบฟอร์มหรือมี spec แต่ชื่อยังต้องถูก', () => {
  const green = { labels: ['risk:green'], body: '', repoFiles: [] };
  expect(check(green)).toEqual([]);
  expect(check({ ...green, title: 'แก้คำผิด' })).toHaveLength(1);
});

it('ปล่อยรุ่นจาก develop เข้า main ไม่ต้องกรอกแบบฟอร์ม แต่แก้ด่วนเข้า main ต้องกรอก', () => {
  const release = { base: 'main', title: 'release: v0.1.0', body: '' };
  expect(check({ ...release, head: 'develop' })).toEqual([]);
  expect(check({ ...release, head: 'fix/A4-crash' }).length).toBeGreaterThan(0);
});
