import { type PushResult, pushReplySchema, pushResultSchema } from '@pos/core';
import { fetchJson } from '../platform/index.ts';
import type { DeviceDatabase } from './database.ts';
import {
  type Batch,
  deleteOldSent,
  type QueueOwner,
  readBatch,
  saveResults,
  saveStuck,
} from './queue.ts';
import { timeRequest } from './sale-clock.ts';
import { applyPull, readPullProgress } from './shop-data.ts';
import { applyStock, readStockTime } from './stock.ts';

const TIMEOUT_MS = 60_000;

/** ยังไม่สำเร็จ ให้รอแล้วลองใหม่ */
export class NotFinished extends Error {
  override name = 'NotFinished';
  /** รหัสที่เซิร์ฟเวอร์ตอบ ถ้ามี */
  readonly code: unknown;

  constructor(message: string, { code, ...options }: ErrorOptions & { code?: unknown } = {}) {
    super(message, options);
    this.code = code;
  }
}

/** เซิร์ฟเวอร์ไม่ให้ส่งในนามเครื่องนี้ ส่งซ้ำก็ได้ผลเดิม */
export const isRefused = (error: unknown) =>
  error instanceof NotFinished &&
  (error.code === 'wrong_device' || error.code === 'device_revoked');

type Reply = {
  results: PushResult[];
  /** เซิร์ฟเวอร์ตอบแล้วแต่แอปรุ่นนี้อ่านผลไม่ได้ */
  unreadable: number;
  serverTime: string;
  lastRev: number;
  quarantined: number | undefined;
};

function readReply(value: unknown): Reply {
  const { results, ...rest } = pushReplySchema.parse(value);
  const readable = results.flatMap((result) => pushResultSchema.safeParse(result).data ?? []);
  return {
    ...rest,
    results: readable,
    unreadable: results.length - readable.length,
    quarantined: rest.quarantined,
  };
}

export const errorCode = (result: unknown) => (result as { code?: unknown } | null)?.code;

/** `null` คือเซิร์ฟเวอร์อ่านคำขอนี้แล้วไม่รับรูปแบบหรือขนาด ส่งชุดเดิมซ้ำก็ได้ผลเดิม */
async function pushBatch(
  { deviceId, pendingCount, operations }: Batch,
  onRevoked: () => Promise<void>,
): Promise<Reply | null> {
  const noteTime = timeRequest();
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
  if (reply.ok) {
    const read = readReply(reply.result);
    noteTime(read.serverTime);
    return read;
  }
  const code = errorCode(reply.result);
  if ((reply.status === 400 || reply.status === 413) && typeof code === 'string') return null;
  if (code === 'device_revoked') await onRevoked();
  throw new NotFinished(`push ${reply.status}`, { code });
}

/**
 * ส่งงานค้างจนหมด คืนเลขล่าสุดของข้อมูลร้าน โยนข้อผิดพลาดเมื่อต้องลองใหม่
 * เรียกโดยไม่มีงานค้างก็ยังได้รู้ว่าเซิร์ฟเวอร์ตอบ
 */
export async function pushAll(
  database: DeviceDatabase,
  onRevoked: () => Promise<void>,
  owner: QueueOwner = 'active',
): Promise<number> {
  let lastRev: number | undefined;
  /** งานถึงลำดับนี้ลองแล้วในรอบนี้ แม้ยังอยู่ในคิว */
  let triedUntil = 0;
  let stuck = 0;
  /** ส่งทีละงานจนพ้นลำดับนี้ เพราะทั้งชุดเพิ่งถูกปฏิเสธ */
  let oneByOneUntil = 0;
  let saveError: unknown;
  for (;;) {
    const batch = await readBatch(database, triedUntil, owner);
    const first = batch.operations[0];
    if (!first && lastRev !== undefined) break;
    if (first && first.seq <= oneByOneUntil) batch.operations = [first];
    const lastSeq = batch.operations.at(-1)?.seq ?? triedUntil;

    const reply = await pushBatch(batch, onRevoked);
    if (reply) {
      const { results, unreadable } = reply;
      try {
        await saveResults(database, reply);
      } catch (error) {
        // พื้นที่เต็มก็ยังส่งงานที่เหลือให้ถึงเซิร์ฟเวอร์ก่อน รอบหน้าส่งซ้ำได้เพราะเซิร์ฟเวอร์กันซ้ำ
        saveError = error;
      }
      if (results.length + unreadable < batch.operations.length) {
        throw new NotFinished('เซิร์ฟเวอร์หยุดกลางชุด');
      }
      stuck += unreadable;
      triedUntil = lastSeq;
      lastRev = reply.lastRev;
    } else if (!first) {
      throw new NotFinished('เซิร์ฟเวอร์ไม่รับคำขอที่ไม่มีงาน');
    } else if (batch.operations.length > 1) {
      oneByOneUntil = lastSeq;
    } else {
      // งานยังอยู่ในคิว แต่ไม่ขวางงานถัดไป
      stuck += 1;
      triedUntil = first.seq;
    }
  }
  await deleteOldSent(database);
  if (saveError) throw saveError;
  await saveStuck(database, stuck);
  return lastRev;
}

/** ดึงข้อมูลร้านจนครบ โยนข้อผิดพลาดเมื่อต้องลองใหม่ */
export async function pullAll(
  database: DeviceDatabase,
  onRevoked: () => Promise<void>,
): Promise<void> {
  for (;;) {
    const { cursor } = await readPullProgress(database);
    const noteTime = timeRequest();
    const { ok, status, result } = await fetchJson('GET', `/v1/sync/pull?from=${cursor}`, {
      timeoutMs: TIMEOUT_MS,
    });
    if (!ok) {
      if (errorCode(result) === 'device_revoked') await onRevoked();
      throw new NotFinished(`pull ${status}`);
    }
    // ก่อนเก็บข้อมูลร้าน หน้าขายที่อ่านใหม่จึงคิด VAT ของวันที่ถูก
    noteTime((result as { serverTime?: unknown } | null)?.serverTime);
    const next = await applyPull(database, result);
    if ((result as { hasMore?: unknown }).hasMore !== true) return;
    if (next.cursor <= cursor) throw new NotFinished('ดึงแล้วไม่คืบหน้า');
  }
}

/** ดึงยอดคงเหลือที่เปลี่ยน หรือทั้งหมดเมื่อ `isFull` โยนข้อผิดพลาดเมื่อต้องลองใหม่ */
export async function pullStock(
  database: DeviceDatabase,
  isFull: boolean,
  onRevoked: () => Promise<void>,
): Promise<void> {
  const since = isFull ? null : await readStockTime(database);
  const query = since === null ? '' : `?since=${encodeURIComponent(since)}`;
  const { ok, status, result } = await fetchJson('GET', `/v1/sync/stock${query}`, {
    timeoutMs: TIMEOUT_MS,
  });
  if (!ok) {
    if (errorCode(result) === 'device_revoked') await onRevoked();
    throw new NotFinished(`stock ${status}`);
  }
  await applyStock(database, result, since === null);
}
