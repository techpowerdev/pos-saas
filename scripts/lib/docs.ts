import { GROUPS } from './groups.ts';

export type Doc = { path: string; content: string };

const DOC_PATTERN = /^docs\/(specs|adr)\/([^/]+)\/([^/]+)\.md$/;
const NAME_PATTERNS = {
  specs: /^[A-Z]\d+-[a-z0-9-]+$/,
  adr: /^[A-Z]\d+-\d{2}-[a-z0-9-]+$/,
};

function parse({ path, content }: Doc) {
  const match = DOC_PATTERN.exec(path);
  return {
    kind: match?.[1] as 'specs' | 'adr' | undefined,
    group: match?.[2] ?? '',
    name: match?.[3] ?? '',
    title: /^# (.+)$/m.exec(content)?.[1]?.trim(),
    status: /^- สถานะ: (.+)$/m.exec(content)?.[1]?.trim(),
  };
}

export function checkDoc(doc: Doc): string[] {
  const { kind, group, name, title, status } = parse(doc);
  if (!kind) return [`${doc.path}: ต้องอยู่ที่ docs/specs/<กลุ่ม>/ หรือ docs/adr/<กลุ่ม>/`];
  const problems: string[] = [];
  if (!Object.hasOwn(GROUPS, group)) problems.push(`${doc.path}: ไม่มีกลุ่ม "${group}"`);
  if (!NAME_PATTERNS[kind].test(name)) {
    const example = kind === 'specs' ? 'A4-sync-push.md' : 'A4-01-retry-policy.md';
    problems.push(`${doc.path}: ชื่อไฟล์ต้องเป็นแบบ ${example}`);
  }
  if (!title) problems.push(`${doc.path}: ไม่มีหัวเรื่อง (# ...)`);
  if (!status) problems.push(`${doc.path}: ไม่มีบรรทัด "- สถานะ: ..."`);
  return problems;
}

export function buildIndex(docs: Doc[]): string {
  const parsed = docs
    .map((doc) => ({ ...parse(doc), link: doc.path.replace(/^docs\//, '') }))
    .sort((a, b) => (a.link < b.link ? -1 : 1));

  const sections = Object.entries(GROUPS).flatMap(([group, label]) => {
    const rows = [
      ...parsed.filter((doc) => doc.group === group && doc.kind === 'specs'),
      ...parsed.filter((doc) => doc.group === group && doc.kind === 'adr'),
    ].map(
      ({ kind, title, status, link }) =>
        `| ${kind === 'specs' ? 'spec' : 'ADR'} | [${title}](${link}) | ${status} |`,
    );
    if (rows.length === 0) return [];
    return [[`## ${label} (${group})`, '', '| ชนิด | เรื่อง | สถานะ |', '|---|---|---|', ...rows]];
  });

  return `${[
    '<!-- สร้างด้วย npm run docs ห้ามแก้มือ -->',
    '# เอกสารของโปรเจกต์',
    '',
    'spec บอกว่างานหนึ่งทำอะไรและผ่านเมื่อไร ส่วน ADR บอกว่าตัดสินใจอะไรและเพราะอะไร',
    ...sections.flatMap((section) => ['', ...section]),
  ].join('\n')}\n`;
}
