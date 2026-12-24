import { MAX_PUSH_OPERATIONS, type PushResult, toJsonNames } from '@pos/core';
import { readRecord } from './contact.ts';
import type { DeviceDatabase, Operation } from './database.ts';
import { withLocalErrors } from './local-error.ts';

/** เซิร์ฟเวอร์รับคำขอละไม่เกิน 2 MB เผื่อไว้ให้ส่วนหัวของคำขอ */
const MAX_BATCH_BYTES = 1_500_000;
/** เผื่อเซิร์ฟเวอร์ต้องกู้ข้อมูลย้อน */
const KEEP_SENT_MS = 30 * 86_400_000;
const DELETE_LIMIT = 500;

export type Batch = { deviceId: string; pendingCount: number; operations: Operation[] };

function fitRequest(operations: Operation[]): Operation[] {
  const encoder = new TextEncoder();
  let bytes = 0;
  const end = operations.findIndex((operation, index) => {
    bytes += encoder.encode(JSON.stringify(toJsonNames(operation))).length;
    // งานเดียวที่ใหญ่เกินยังต้องลองส่ง ไม่งั้นจะขวางคิวตลอดไป
    return bytes > MAX_BATCH_BYTES && index > 0;
  });
  return end === -1 ? operations : operations.slice(0, end);
}

/** งานชุดถัดไปที่อยู่หลังลำดับ `after` หยุดด้วย `device_replaced` เมื่อเบราว์เซอร์เปลี่ยนไปใช้เครื่องอื่นแล้ว */
export function readBatch(database: DeviceDatabase, after: number): Promise<Batch> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, database.operations, async () => {
      const { deviceId } = await database.requireActiveDevice();
      const pending = database.operations.where('pendingSeq').above(after);
      return {
        deviceId,
        pendingCount: await database.operations.orderBy('pendingSeq').count(),
        operations: fitRequest(await pending.limit(MAX_PUSH_OPERATIONS).toArray()),
      };
    }),
  );
}

/** บันทึกคำตอบทั้งชุดในครั้งเดียว ถ้าแอปปิดก่อนหน้านี้ งานจะถูกส่งซ้ำและเซิร์ฟเวอร์ตอบว่าเคยรับแล้ว */
export function saveResults(
  database: DeviceDatabase,
  results: PushResult[],
  serverTime: string,
): Promise<void> {
  return withLocalErrors(() =>
    database.transaction('rw', database.state, database.operations, async () => {
      await database.requireDevice();
      const now = Date.now();
      let quarantined = 0;
      for (const { opId, status, errorCode } of results) {
        const operation = await database.operations.get({ opId });
        if (operation?.pendingSeq === undefined) continue;
        const { pendingSeq: _sent, ...rest } = operation;
        await database.operations.put({ ...rest, sentAt: now, result: { status, errorCode } });
        if (status === 'quarantined') quarantined += 1;
      }
      const record = await readRecord(database, now);
      await database.writeState('sync', {
        ...record,
        contactAt: now,
        offlineMs: 0,
        seenAt: now,
        clockSkewMs: now - Date.parse(serverTime),
        quarantined: record.quarantined + quarantined,
      });
    }),
  );
}

export function saveStuck(database: DeviceDatabase, stuck: number): Promise<void> {
  return withLocalErrors(() =>
    database.transaction('rw', database.state, async () => {
      await database.requireDevice();
      const record = await readRecord(database, Date.now());
      if (record.stuck !== stuck) await database.writeState('sync', { ...record, stuck });
    }),
  );
}

/** ลบงานที่ส่งแล้วนานพอ คืนพื้นที่ให้เครื่อง */
export function deleteOldSent(database: DeviceDatabase): Promise<void> {
  return withLocalErrors(() =>
    database.transaction('rw', database.state, database.operations, async () => {
      await database.requireDevice();
      const keepAfter = Date.now() - KEEP_SENT_MS;
      const old = await database.operations
        .orderBy('seq')
        .until(({ sentAt }) => sentAt !== undefined && sentAt > keepAfter)
        .filter(({ sentAt }) => sentAt !== undefined)
        .limit(DELETE_LIMIT)
        .primaryKeys();
      await database.operations.bulkDelete(old);
    }),
  );
}
