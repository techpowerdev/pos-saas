import { formatDocumentNo, orderCreateSchema } from '@pos/core';
import type { DeviceDatabase } from './database.ts';
import { withLocalErrors } from './local-error.ts';

export type PendingBill = {
  opId: string;
  soldAt: string;
  /** `null` เมื่ออ่านเนื้อหาไม่ได้ เช่น บิลจากแอปรุ่นที่ใหม่กว่า */
  number: string | null;
  totalSatang: number | null;
};

/** บิลที่รอส่ง เรียงจากเก่าสุด ไม่รวมงานอื่น เช่น เปิดกะ */
export function readPendingBills(database: DeviceDatabase, limit: number): Promise<PendingBill[]> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, database.operations, async () => {
      await database.requireDevice();
      const series = (await database.readState('context'))?.docSeries ?? [];
      const operations = await database.operations
        .orderBy('pendingSeq')
        .filter(({ type }) => type === 'order.create')
        .limit(limit)
        .toArray();
      return operations.map(({ opId, occurredAt, payload }) => {
        const order = orderCreateSchema.safeParse(payload).data;
        const prefix = series.find(({ id }) => id === order?.document.seriesId)?.prefix;
        return {
          opId,
          soldAt: order?.soldAt ?? occurredAt,
          number: order && prefix ? formatDocumentNo(prefix, order.document.docNo) : null,
          totalSatang: order?.totalSatang ?? null,
        };
      });
    }),
  );
}
