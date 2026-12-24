const evidence = /\.(png|jpe?g|webp|gif|heic|mp4|mov|webm|log|zip|har)$/i;
const databaseDump = /\.(dump|bak|sqlite3?)$/i;
const envFile = /(^|\/)\.env(\.|$)/;

/** ภาพ วิดีโอ log และข้อมูลสำรองต้องไม่เข้า repo ยกเว้นภาพที่แอปใช้จริง */
export function checkFileName(path: string): string[] {
  if (envFile.test(path) && !path.endsWith('.env.example')) {
    return [`${path}: ห้าม commit ไฟล์ .env`];
  }
  if (databaseDump.test(path)) return [`${path}: ห้าม commit ข้อมูลสำรอง`];
  if (evidence.test(path) && !path.startsWith('apps/web/public/')) {
    return [`${path}: ห้าม commit ภาพ วิดีโอ หรือ log ให้แนบใน GitHub Actions แทน`];
  }
  return [];
}

const planningLink = /https?:\/\/(?:claude\.ai\/(?:code\/)?artifact|docs\.google\.com)\//;

/** repo เป็น public จึงห้ามมีลิงก์ไปเอกสารวางแผน */
export function hasPlanningLink(text: string): boolean {
  return planningLink.test(text);
}

export function checkFileContent(path: string, content: string): string[] {
  const problems: string[] = [];
  if (hasPlanningLink(content)) problems.push(`${path}: ห้ามใส่ลิงก์เอกสารวางแผน`);
  if (path.startsWith('.github/workflows/') && /^\s*pull_request_target\b/m.test(content)) {
    problems.push(`${path}: ห้ามใช้ pull_request_target เพราะโค้ดจาก fork จะเข้าถึงรหัสลับได้`);
  }
  return problems;
}
