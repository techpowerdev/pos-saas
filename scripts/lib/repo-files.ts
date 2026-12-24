import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

/** ไฟล์ที่อยู่ใน git และไฟล์ใหม่ที่ยังไม่ได้ commit แต่ไม่ถูก ignore */
export function listRepoFiles(): string[] {
  const output = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { encoding: 'utf8' },
  );
  return output.split('\0').filter((path) => path !== '' && existsSync(path));
}

export function isTaskDoc(path: string): boolean {
  return /^docs\/(specs|adr)\//.test(path);
}
