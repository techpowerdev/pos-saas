import type { ShopTransaction } from '../platform/index.ts';
import { type ReceivedOperation, Rejected } from './handler.ts';

/** นาฬิกาเครื่องที่ผิดทำให้ยอดไปอยู่ผิดวัน จึงรับเฉพาะเวลาตั้งแต่เปิดร้านจนถึงตอนนี้ เผื่อข้างละ 1 วัน */
export async function requireRecentTimes(
  tx: ShopTransaction,
  { waived }: Pick<ReceivedOperation, 'waived'>,
  times: readonly string[],
): Promise<void> {
  if (waived.includes('wrong_time')) return;
  const { rows } = await tx.query<{ ok: boolean }>(
    `SELECT bool_and(at BETWEEN s.created_at - interval '1 day' AND now() + interval '1 day') AS ok
     FROM pos.shops s, unnest($1::timestamptz[]) AS at`,
    [times],
  );
  if (rows[0]?.ok !== true) throw new Rejected('wrong_time');
}
