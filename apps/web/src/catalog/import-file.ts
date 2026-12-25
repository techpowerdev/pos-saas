/** ค่าหนึ่งช่องในไฟล์ `null` คือช่องว่าง */
export type Cell = string | number | null;
/** `rows[0]` คือแถวที่ 1 ใน Excel */
export type Sheet = { name: string; rows: readonly (readonly Cell[])[] };
export type FileResult = { sheets: Sheet[]; error?: never } | { sheets?: never; error: string };

const MAX_FILE_BYTES = 5 * 1024 * 1024;

const FILE_ERRORS: Record<string, string> = {
  XLS_FILE_NOT_SUPPORTED:
    'ไฟล์นี้เป็นรูปแบบเก่า (.xls) หรือตั้งรหัสผ่านไว้ เปิดใน Excel แล้วบันทึกเป็น .xlsx แบบไม่มีรหัสผ่าน',
  FILE_NOT_SUPPORTED: 'ไฟล์นี้ไม่ใช่ .xlsx เปิดในโปรแกรมตารางแล้วบันทึกเป็น .xlsx ก่อน',
};
const DAMAGED = 'เปิดไฟล์นี้ไม่ได้ ไฟล์อาจเสีย ลองเปิดใน Excel แล้วบันทึกเป็น .xlsx ใหม่';

function cellOf(value: unknown): Cell {
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (value === null || value === undefined) return null;
  return String(value).trim() || null;
}

/** อ่านในเครื่องนี้เท่านั้น ไม่ส่งไฟล์ไปไหน */
export async function readImportFile(file: Blob): Promise<FileResult> {
  if (file.size > MAX_FILE_BYTES) {
    return { error: 'ไฟล์ใหญ่เกิน 5 MB ลบรูปหรือแผ่นงานที่ไม่ใช้ออก แล้วเลือกใหม่' };
  }
  // ตัวอ่านไฟล์โหลดเฉพาะเมื่อใช้ แบบนี้ไม่สร้าง worker จึงไม่ต้องผ่อนกฎความปลอดภัยของหน้าเว็บ
  const reader = await import('read-excel-file/universal-single-thread').catch(() => null);
  if (!reader) return { error: 'เปิดตัวอ่านไฟล์ไม่สำเร็จ ตรวจเน็ตแล้วลองใหม่' };
  try {
    const sheets = await reader.default(await file.arrayBuffer());
    return {
      sheets: sheets.map(({ sheet, data }) => ({
        name: sheet,
        rows: data.map((row) => row.map(cellOf)),
      })),
    };
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : '';
    return { error: FILE_ERRORS[code] ?? DAMAGED };
  }
}
