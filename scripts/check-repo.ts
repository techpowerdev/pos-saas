import { existsSync, readFileSync } from 'node:fs';
import { checkBoundaries } from './lib/boundaries.ts';
import { buildIndex, checkDoc, type Doc } from './lib/docs.ts';
import { checkFileContent, checkFileName } from './lib/files.ts';
import { isTaskDoc, listRepoFiles } from './lib/repo-files.ts';

const problems: string[] = [];
const docs: Doc[] = [];

for (const path of listRepoFiles()) {
  problems.push(...checkFileName(path));
  const content = readFileSync(path, 'utf8');
  problems.push(...checkFileContent(path, content));
  if (/\.tsx?$/.test(path)) problems.push(...checkBoundaries(path, content));
  if (isTaskDoc(path)) docs.push({ path, content });
}

problems.push(...docs.flatMap(checkDoc));
const index = existsSync('docs/README.md') ? readFileSync('docs/README.md', 'utf8') : '';
if (index !== buildIndex(docs)) problems.push('docs/README.md: ไม่ตรงกับไฟล์จริง ให้รัน npm run docs');

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('โครง repo ถูกต้อง');
