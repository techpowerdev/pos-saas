import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { checkPullRequest } from './lib/pull-request.ts';
import { listRepoFiles } from './lib/repo-files.ts';

// อ่านจากไฟล์ event แทนการแทรกค่าใน workflow เพราะชื่อและคำอธิบาย PR เป็นข้อความที่คนนอกเขียนได้
const eventPath = process.env.GITHUB_EVENT_PATH;
if (!eventPath) throw new Error('ใช้ได้เฉพาะใน GitHub Actions');
const { pull_request: pr } = JSON.parse(readFileSync(eventPath, 'utf8'));

const changedFiles = execFileSync(
  'git',
  ['diff', '--name-only', '-z', `${pr.base.sha}...${pr.head.sha}`],
  { encoding: 'utf8' },
)
  .split('\0')
  .filter(Boolean);

const problems = checkPullRequest({
  title: pr.title,
  body: pr.body ?? '',
  base: pr.base.ref,
  head: pr.head.repo?.full_name === pr.base.repo.full_name ? pr.head.ref : '',
  labels: pr.labels.map((label: { name: string }) => label.name),
  changedFiles,
  repoFiles: listRepoFiles(),
});

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('แบบฟอร์ม PR ครบ');
