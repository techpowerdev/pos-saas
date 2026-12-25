import type { SalesExport } from '@pos/core';
import { exportSheets } from './export-sheets.ts';
import { writeXlsx } from './xlsx-writer.ts';

/** โหลดด้วย `import()` เท่านั้น ส่วนสร้างไฟล์จึงไม่อยู่ในแอปที่เปิดทุกวัน `null` คือถูกยกเลิก */
export async function createExportFile(
  data: SalesExport,
  isCancelled?: () => boolean,
): Promise<File | null> {
  const { from, to } = data.report;
  const blob = await writeXlsx(exportSheets(data), isCancelled);
  return blob && new File([blob], `ยอดขาย-${from}-ถึง-${to}.xlsx`, { type: blob.type });
}
