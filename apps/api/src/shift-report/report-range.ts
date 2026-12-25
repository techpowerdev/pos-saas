import { businessDate, periodRange, type ReportRange, type SalesReportQuery } from '@pos/core';
import { AppError, type ShopTransaction } from '../platform/index.ts';

export type ReportScope = {
  range: ReportRange;
  readAt: Date;
  shopName: string;
  timeZone: string;
  /** แบบ HH:MM:SS */
  dayCutover: string;
};

/** แปลงช่วงที่ขอเป็นวันที่ขายตามเขตเวลาและเวลาตัดวันของร้าน เรียกก่อนคำสั่งอื่นของรายงาน */
export async function readReportScope(
  tx: ShopTransaction,
  shopId: string,
  query: SalesReportQuery,
): Promise<ReportScope> {
  // การคอมไพล์คำสั่งใช้เวลาราว 1 วินาที มากกว่าเวลาอ่านรายงานเอง
  await tx.query('SET LOCAL jit = off');
  const { rows } = await tx.query<Pick<ReportScope, 'shopName' | 'timeZone' | 'dayCutover'>>(
    `SELECT name AS "shopName", timezone AS "timeZone", day_cutover::text AS "dayCutover"
     FROM pos.shops WHERE id = $1`,
    [shopId],
  );
  const shop = rows[0];
  if (!shop) throw new AppError(404, 'shop_not_found', 'ไม่พบร้านนี้');
  const readAt = new Date();
  const range =
    'period' in query ? periodRange(query.period, businessDate({ at: readAt, ...shop })) : query;
  return { range, readAt, ...shop };
}

/**
 * join ที่อ่านตารางขวาทีละแถวผ่านดัชนีเสมอ ใช้กับตารางที่โตตามจำนวนบิล
 * `OFFSET 0` ห้ามฐานข้อมูลเปลี่ยนเป็น join แบบอื่น ซึ่งช้าจนหมดเวลาเมื่อสถิติเก่ากว่าข้อมูลจริงมาก
 */
export const perRow = (from: string, alias: string): string =>
  `CROSS JOIN LATERAL (SELECT ${alias}.* FROM ${from} OFFSET 0) ${alias}`;
