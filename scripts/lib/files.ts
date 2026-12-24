const EVIDENCE_FILE = /\.(png|jpe?g|webp|gif|heic|mp4|mov|webm|log|zip|har)$/i;
const DATABASE_DUMP = /\.(dump|bak|sqlite3?)$/i;
const ENV_FILE = /(^|\/)\.env(\.|$)/;

/** ภาพ วิดีโอ log และข้อมูลสำรองต้องไม่เข้า repo ยกเว้นภาพที่แอปใช้จริง */
export function checkFileName(path: string): string[] {
  if (ENV_FILE.test(path) && !path.endsWith('.env.example')) {
    return [`${path}: ห้าม commit ไฟล์ .env`];
  }
  if (DATABASE_DUMP.test(path)) return [`${path}: ห้าม commit ข้อมูลสำรอง`];
  if (EVIDENCE_FILE.test(path) && !path.startsWith('apps/web/public/')) {
    return [`${path}: ห้าม commit ภาพ วิดีโอ หรือ log ให้แนบใน GitHub Actions แทน`];
  }
  return [];
}

const PLANNING_LINK = /https?:\/\/(?:claude\.ai\/(?:code\/)?artifact|docs\.google\.com)\//;

/** repo เป็น public จึงห้ามมีลิงก์ไปเอกสารวางแผน */
export function hasPlanningLink(text: string): boolean {
  return PLANNING_LINK.test(text);
}

export function checkFileContent(path: string, content: string): string[] {
  const problems: string[] = [];
  if (hasPlanningLink(content)) problems.push(`${path}: ห้ามใส่ลิงก์เอกสารวางแผน`);
  if (path.startsWith('.github/workflows/') && /^\s*pull_request_target\b/m.test(content)) {
    problems.push(`${path}: ห้ามใช้ pull_request_target เพราะโค้ดจาก fork จะเข้าถึงรหัสลับได้`);
  }
  return problems;
}
