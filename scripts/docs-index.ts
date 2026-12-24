import { readFileSync, writeFileSync } from 'node:fs';
import { buildIndex } from './lib/docs.ts';
import { isTaskDoc, listRepoFiles } from './lib/repo-files.ts';

const docs = listRepoFiles()
  .filter(isTaskDoc)
  .map((path) => ({ path, content: readFileSync(path, 'utf8') }));
writeFileSync('docs/README.md', buildIndex(docs));
