import { hasPlanningLink } from './files.ts';
import { GROUPS } from './groups.ts';

export type PullRequest = {
  title: string;
  body: string;
  base: string;
  head: string;
  labels: string[];
  changedFiles: string[];
  repoFiles: string[];
};

const PR_TYPES = 'feat|fix|refactor|perf|test|docs|build|ci|chore';
const titlePattern = new RegExp(
  `^(?:${PR_TYPES})\\((${Object.keys(GROUPS).join('|')})\\): \\S.* \\[([A-Z]\\d+)\\]$`,
);
const REQUIRED_SECTIONS = ['ผลตามเกณฑ์', 'วิธีลอง', 'ยังไม่ได้ทดสอบ', 'จุดที่ต่างจาก spec'];

function sectionsOf(body: string): Map<string, string> {
  const text = body.replaceAll('\r\n', '\n').replace(/<!--[\s\S]*?-->/g, '');
  const sections = new Map<string, string>();
  for (const part of text.split(/^## /m).slice(1)) {
    const [heading = '', ...rest] = part.split('\n');
    sections.set(heading.trim(), rest.join('\n').trim());
  }
  return sections;
}

function checkEvidence(section: string): string[] {
  const rows = section
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|'))
    .slice(2)
    .map((line) =>
      line
        .replace(/^\||\|$/g, '')
        .split(/(?<!\\)\|/)
        .map((cell) => cell.trim()),
    );
  if (rows.length === 0) return ['ตาราง "ผลตามเกณฑ์" ยังไม่มีแถว'];
  return rows.some((cells) => cells.length < 3 || cells.some((cell) => cell === ''))
    ? ['ตาราง "ผลตามเกณฑ์" มีช่องว่าง ต้องมีเกณฑ์ ผล และหลักฐานทุกแถว']
    : [];
}

const isDocument = (path: string) => path.startsWith('docs/') || path.endsWith('.md');

export function checkPullRequest(pr: PullRequest): string[] {
  const problems: string[] = [];
  if (hasPlanningLink(pr.body)) problems.push('คำอธิบาย PR มีลิงก์เอกสารวางแผน');

  // PR ปล่อยรุ่นรวมหลายงานที่ผ่านการตรวจแล้ว
  if (pr.base === 'main' && pr.head === 'develop') return problems;

  const title = titlePattern.exec(pr.title);
  if (!title) {
    problems.push('ชื่อ PR ต้องเป็นแบบ feat(sync): ส่งบิลขึ้นเซิร์ฟเวอร์ [A4]');
  }
  if (pr.labels.includes('risk:green')) return problems;

  const sections = sectionsOf(pr.body);
  for (const heading of REQUIRED_SECTIONS) {
    if (!sections.get(heading)) problems.push(`หัวข้อ "${heading}" ว่างหรือหายไป`);
  }
  problems.push(...checkEvidence(sections.get('ผลตามเกณฑ์') ?? ''));

  const task = title?.[2];
  if (task && pr.changedFiles.some((path) => !isDocument(path))) {
    const spec = new RegExp(`^docs/specs/[^/]+/${task}-[^/]+\\.md$`);
    if (!pr.repoFiles.some((path) => spec.test(path))) {
      problems.push(`แก้โค้ดแต่ไม่มี spec ของงาน ${task} ใน docs/specs`);
    }
  }
  return problems;
}
