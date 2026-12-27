import { type PushRequest, type PushResponse, pushResponseSchema } from '@pos/core';
import type { Database } from '../platform/index.ts';
import type { Sender } from './handler.ts';
import { findQueueOwner } from './previous-device.ts';
import { countQuarantined } from './quarantine-list.ts';
import { type OnInternalError, type OperationResult, receiveOperation } from './receive.ts';
import { requireRoom } from './send-limit.ts';

type Reporter = {
  onInternalError: OnInternalError;
  /** หยุดกลางชุด งานที่เหลือเครื่องต้องส่งใหม่ */
  onInterrupted: (error: unknown) => void;
  /** เครื่องนี้ส่งข้อมูลเต็มเพดาน */
  onLimited: (deviceId: string) => void;
};

/** รับทีละงานตามลำดับ ถ้าฐานข้อมูลขัดข้องกลางชุด ตอบเฉพาะงานที่บันทึกแล้ว */
export async function push(
  database: Database,
  signedIn: Sender,
  { deviceId, operations, pendingCount }: PushRequest,
  { onInternalError, onInterrupted, onLimited }: Reporter,
): Promise<PushResponse> {
  const sender = await findQueueOwner(database, signedIn, deviceId);
  await requireRoom(database, sender, () => onLimited(sender.deviceId));
  const results: OperationResult[] = [];
  for (const operation of operations) {
    try {
      results.push(await receiveOperation(database, sender, operation, onInternalError));
    } catch (error) {
      if (results.length === 0) throw error;
      onInterrupted(error);
      break;
    }
  }
  const finished = await finish(database, sender, pendingCount - results.length);
  return pushResponseSchema.parse({ results, ...finished });
}

async function finish(
  database: Database,
  sender: Sender,
  pending: number,
): Promise<Omit<PushResponse, 'results'>> {
  const { shopId, deviceId } = sender;
  return database.withShop(shopId, async (tx) => {
    const { rows } = await tx.query<{ now: Date; last_rev: string }>(
      `UPDATE pos.devices SET pending_ops = $3,
         -- เครื่องที่ถูกถอดไม่มีใครบันทึกเวลาให้ หน้าเครื่องขายใช้ดูว่าจำนวนนี้แจ้งหลังถูกถอด
         last_seen_at = CASE WHEN revoked_at IS NULL THEN last_seen_at ELSE now() END
       WHERE shop_id = $1 AND id = $2
       RETURNING now(), (SELECT last_rev FROM pos.shop_revs WHERE shop_id = $1) AS last_rev`,
      [shopId, deviceId, Math.max(0, pending)],
    );
    const row = rows[0];
    if (!row) throw new Error('ไม่พบเครื่องที่ส่งงาน');
    return {
      serverTime: row.now.toISOString(),
      lastRev: Number(row.last_rev),
      quarantined: await countQuarantined(tx, sender),
    };
  });
}
