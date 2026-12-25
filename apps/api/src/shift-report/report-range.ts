import { businessDate, periodRange, type ReportRange, type SalesReportQuery } from '@pos/core';
import { AppError, type ShopTransaction } from '../platform/index.ts';

type ReportScope = {
  range: ReportRange;
  readAt: Date;
  /** แบบ HH:MM:SS */
  dayCutover: string;
};

/** แปลงช่วงที่ขอเป็นวันที่ขายตามเขตเวลาและเวลาตัดวันของร้าน */
export async function readReportScope(
  tx: ShopTransaction,
  shopId: string,
  query: SalesReportQuery,
): Promise<ReportScope> {
  const { rows } = await tx.query<{ timeZone: string; dayCutover: string }>(
    `SELECT timezone AS "timeZone", day_cutover::text AS "dayCutover"
     FROM pos.shops WHERE id = $1`,
    [shopId],
  );
  const shop = rows[0];
  if (!shop) throw new AppError(404, 'shop_not_found', 'ไม่พบร้านนี้');
  const readAt = new Date();
  const range =
    'period' in query ? periodRange(query.period, businessDate({ at: readAt, ...shop })) : query;
  return { range, readAt, dayCutover: shop.dayCutover };
}
