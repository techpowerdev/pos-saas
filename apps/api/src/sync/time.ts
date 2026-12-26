import type { ShopTransaction } from '../platform/index.ts';
import { type ReceivedOperation, Rejected } from './handler.ts';

/**
 * นาฬิกาเครื่องที่ผิดทำให้ยอดไปอยู่ผิดวัน จึงรับเฉพาะเวลาตั้งแต่เปิดร้านจนถึงตอนนี้ เผื่อข้างละ 1 วัน
 * ชื่อช่องใน `times` บอกเจ้าของว่าเวลาไหนผิด
 */
export async function requireRecentTimes(
  tx: ShopTransaction,
  { waived }: Pick<ReceivedOperation, 'waived'>,
  times: Readonly<Record<string, string>>,
): Promise<void> {
  if (waived.includes('wrong_time')) return;
  const { rows } = await tx.query<{ field: string }>(
    `SELECT t.field FROM pos.shops s, unnest($1::text[], $2::timestamptz[]) AS t (field, at)
     WHERE t.at NOT BETWEEN s.created_at - interval '1 day' AND now() + interval '1 day'`,
    [Object.keys(times), Object.values(times)],
  );
  if (rows.length > 0) throw new Rejected('wrong_time', rows.map(({ field }) => field).join(', '));
}

/**
 * เวลาของประวัติเรื่องโต๊ะ นาฬิกาเครื่องผิดก็ต้องรับงาน ไม่งั้นเครื่องอื่นเห็นโต๊ะไม่ตรงและเก็บเงินผิด
 * ประวัติจึงใช้เวลาที่ได้รับแทน
 */
export async function auditTime(
  tx: ShopTransaction,
  operation: Pick<ReceivedOperation, 'waived'>,
  occurredAt: string,
): Promise<{ occurredAt?: string }> {
  try {
    await requireRecentTimes(tx, operation, { occurredAt });
    return { occurredAt };
  } catch (error) {
    if (error instanceof Rejected) return {};
    throw error;
  }
}
