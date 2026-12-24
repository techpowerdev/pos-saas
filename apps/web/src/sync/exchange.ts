import { type PushResponse, pushResponseSchema } from '@pos/core';
import { fetchJson } from '../platform/index.ts';
import type { DeviceDatabase } from './database.ts';
import { type Batch, finishSending, readBatch, saveResults } from './queue.ts';
import { applyPull, readPullProgress } from './shop-data.ts';

const TIMEOUT_MS = 60_000;

/** ยังไม่สำเร็จ ให้รอแล้วลองใหม่ */
class NotFinished extends Error {
  override name = 'NotFinished';
}

const errorCode = (result: unknown) => (result as { code?: unknown } | null)?.code;

/** `null` คือเซิร์ฟเวอร์อ่านคำขอนี้แล้วไม่รับรูปแบบหรือขนาด ส่งชุดเดิมซ้ำก็ได้ผลเดิม */
async function pushBatch(
  { deviceId, pendingCount, operations }: Batch,
  onRevoked: () => Promise<void>,
): Promise<PushResponse | null> {
  const reply = await fetchJson('POST', '/v1/sync/push', {
    body: {
      deviceId,
      pendingCount,
      operations: operations.map(({ opId, seq, type, entityId, occurredAt, payload }) => ({
        opId,
        seq,
        type,
        entityId,
        occurredAt,
        payload,
      })),
    },
    timeoutMs: TIMEOUT_MS,
  });
  if (reply.ok) return pushResponseSchema.parse(reply.result);
  const code = errorCode(reply.result);
  if ((reply.status === 400 || reply.status === 413) && typeof code === 'string') return null;
  if (code === 'device_revoked') await onRevoked();
  throw new NotFinished(`push ${reply.status}`);
}

/**
 * ส่งงานค้างจนหมด คืนเลขล่าสุดของข้อมูลร้าน โยนข้อผิดพลาดเมื่อต้องลองใหม่
 * เรียกโดยไม่มีงานค้างก็ยังได้รู้ว่าเซิร์ฟเวอร์ตอบ
 */
export async function pushAll(
  database: DeviceDatabase,
  onRevoked: () => Promise<void>,
): Promise<number> {
  let lastRev: number | undefined;
  let skipped = 0;
  let stuck = 0;
  /** ส่งทีละงานจนพ้นลำดับนี้ เพราะทั้งชุดเพิ่งถูกปฏิเสธ */
  let oneByOneUntil = 0;
  for (;;) {
    const batch = await readBatch(database, skipped);
    const first = batch.operations[0];
    if (!first && lastRev !== undefined) break;
    if (first && first.seq <= oneByOneUntil) batch.operations = [first];

    const reply = await pushBatch(batch, onRevoked);
    if (reply) {
      await saveResults(database, reply);
      const answered = new Set(reply.results.map(({ opId }) => opId));
      if (!batch.operations.every(({ opId }) => answered.has(opId))) {
        throw new NotFinished('เซิร์ฟเวอร์หยุดกลางชุด');
      }
      lastRev = reply.lastRev;
    } else if (!first) {
      throw new NotFinished('เซิร์ฟเวอร์ไม่รับคำขอที่ไม่มีงาน');
    } else if (batch.operations.length > 1) {
      oneByOneUntil = batch.operations.at(-1)?.seq ?? 0;
    } else {
      // งานยังอยู่ในคิว แต่ไม่ขวางงานถัดไป
      stuck += 1;
      skipped = first.seq;
    }
  }
  await finishSending(database, stuck);
  return lastRev;
}

/** ดึงข้อมูลร้านจนครบ โยนข้อผิดพลาดเมื่อต้องลองใหม่ */
export async function pullAll(
  database: DeviceDatabase,
  onRevoked: () => Promise<void>,
): Promise<void> {
  for (;;) {
    const { cursor } = await readPullProgress(database);
    const { ok, status, result } = await fetchJson('GET', `/v1/sync/pull?from=${cursor}`, {
      timeoutMs: TIMEOUT_MS,
    });
    if (!ok) {
      if (errorCode(result) === 'device_revoked') await onRevoked();
      throw new NotFinished(`pull ${status}`);
    }
    const next = await applyPull(database, result);
    if ((result as { hasMore?: unknown }).hasMore !== true) return;
    if (next.cursor <= cursor) throw new NotFinished('ดึงแล้วไม่คืบหน้า');
  }
}
