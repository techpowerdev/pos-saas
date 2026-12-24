import { type PushRequest, type PushResponse, pushResponseSchema } from '@pos/core';
import { AppError, type Database } from '../platform/index.ts';
import type { Sender } from './handler.ts';
import { countQuarantined } from './quarantine-list.ts';
import { type OnInternalError, type OperationResult, receiveOperation } from './receive.ts';

/** เครื่องที่หายอาจอยู่ในมือคนอื่น จึงรับงานค้างได้จำกัด (ADR A4-02) */
const REVOKED_GRACE_DAYS = 30;
const MAX_REVOKED_OPERATIONS = 10_000;

type Reporter = {
  onInternalError: OnInternalError;
  /** หยุดกลางชุด งานที่เหลือเครื่องต้องส่งใหม่ */
  onInterrupted: (error: unknown) => void;
};

/** รับทีละงานตามลำดับ ถ้าฐานข้อมูลขัดข้องกลางชุด ตอบเฉพาะงานที่บันทึกแล้ว */
export async function push(
  database: Database,
  sender: Sender,
  { deviceId, operations, pendingCount }: PushRequest,
  { onInternalError, onInterrupted }: Reporter,
): Promise<PushResponse> {
  // จับคู่ใหม่แล้วแต่แท็บเก่ายังถือคิวของเครื่องเดิมอยู่ ถ้ารับไว้ บิลเดิมจะไปอยู่ในชื่อเครื่องใหม่
  if (deviceId !== sender.deviceId) {
    throw new AppError(409, 'wrong_device', 'เครื่องนี้ถูกเปลี่ยนการจับคู่แล้ว กรุณาเปิดแอปใหม่');
  }
  await requireAccepted(database, sender);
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

async function requireAccepted(database: Database, { shopId, deviceId }: Sender): Promise<void> {
  const { rows } = await database.withShop(shopId, (tx) =>
    tx.query<{ accepted: boolean }>(
      `SELECT d.revoked_at IS NULL OR (
           d.revoked_at > now() - make_interval(days => $3)
           AND (SELECT count(*) FROM pos.sync_ops o
                WHERE o.shop_id = $1 AND o.device_id = $2 AND o.received_at > d.revoked_at)
             + (SELECT count(*) FROM pos.sync_conflicts c
                WHERE c.shop_id = $1 AND c.device_id = $2 AND c.received_at > d.revoked_at)
             < $4) AS accepted
       FROM pos.devices d WHERE d.shop_id = $1 AND d.id = $2`,
      [shopId, deviceId, REVOKED_GRACE_DAYS, MAX_REVOKED_OPERATIONS],
    ),
  );
  if (rows[0]?.accepted !== true) {
    throw new AppError(401, 'device_revoked', 'เครื่องนี้ถูกถอดออกจากร้านแล้ว กรุณาติดต่อเจ้าของร้าน');
  }
}

async function finish(
  database: Database,
  sender: Sender,
  pending: number,
): Promise<Omit<PushResponse, 'results'>> {
  const { shopId, deviceId } = sender;
  return database.withShop(shopId, async (tx) => {
    const { rows } = await tx.query<{ now: Date; last_rev: string }>(
      `UPDATE pos.devices SET pending_ops = $3 WHERE shop_id = $1 AND id = $2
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
