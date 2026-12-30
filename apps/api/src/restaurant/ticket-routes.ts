import { type ClaimResult, claimTicketSchema, releaseTicketQuerySchema } from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, deviceOf, parse, parseQuery } from '../account/index.ts';
import { AppError, type Database, type ShopTransaction } from '../platform/index.ts';
import { readTicketChanges } from './ticket-changes.ts';
import { findRoot, lockTickets } from './tickets.ts';

const idParams = z.object({ id: z.uuid() });
/** อยู่ใน URL ของการจองด้วย เพราะเซิร์ฟเวอร์รุ่นเก่าไม่รับช่องใหม่ในเนื้อหา แต่ข้ามช่องใน URL */
const lastSavedQuery = z.object({ lastSavedOpId: z.uuid().optional() });
const changesQuery = lastSavedQuery.extend({
  since: z.string().regex(/^\d+$/).transform(Number).pipe(z.int()),
});

/** กลุ่ม sync เรียกกลุ่มนี้อยู่แล้ว จึงรับตัวตรวจผ่านพารามิเตอร์แทนการเรียกกลับ */
type RequireSaved = (
  tx: ShopTransaction,
  device: { shopId: string; deviceId: string },
  lastSavedOpId: string | undefined,
) => Promise<void>;

type Claimable = {
  isOpen: boolean;
  tableName: string;
  deviceId: string | null;
  claimedAt: Date | null;
  registerName: string | null;
  staffName: string | null;
};

async function readClaimable(tx: ShopTransaction, shopId: string, rootId: string) {
  const { rows } = await tx.query<Claimable>(
    `SELECT t.is_open AS "isOpen", t.table_name AS "tableName", t.claimed_device_id AS "deviceId",
       t.claimed_at AS "claimedAt", g.name AS "registerName", s.name AS "staffName"
     FROM pos.tickets t
     LEFT JOIN pos.devices d ON d.shop_id = $1 AND d.id = t.claimed_device_id
     LEFT JOIN pos.registers g ON g.shop_id = $1 AND g.id = d.register_id
     LEFT JOIN pos.staff s ON s.shop_id = $1 AND s.id = t.claimed_staff_id
     WHERE t.shop_id = $1 AND t.id = $2`,
    [shopId, rootId],
  );
  if (!rows[0]) throw new Error('ไม่พบบิลหลัก');
  return rows[0];
}

type ClaimInput = z.infer<typeof claimTicketSchema> & { ticketId: string };

/** จองคิดเงิน เครื่องเดิมจองซ้ำได้ ส่วนเครื่องอื่นต้องบอกการจองที่เห็นก่อนกดแทน */
async function claimTicket(
  tx: ShopTransaction,
  { shopId, deviceId }: { shopId: string; deviceId: string },
  { ticketId, staffId, takeOver }: ClaimInput,
): Promise<boolean> {
  const rev = await lockTickets(tx, shopId);
  const rootId = await findRoot(tx, shopId, ticketId);
  if (!rootId) throw new AppError(404, 'ticket_not_found', 'ไม่พบบิลของโต๊ะนี้');
  const { rowCount: hasStaff } = await tx.query(
    'SELECT 1 FROM pos.staff WHERE shop_id = $1 AND id = $2 AND archived_at IS NULL',
    [shopId, staffId],
  );
  if (!hasStaff) throw new AppError(404, 'staff_not_found', 'ไม่พบพนักงานคนนี้');

  const now = await readClaimable(tx, shopId, rootId);
  if (!now.isOpen) return false;
  const isOthers = now.deviceId !== null && now.deviceId !== deviceId;
  const hasSeen =
    takeOver?.deviceId.toLowerCase() === now.deviceId &&
    Date.parse(takeOver?.claimedAt ?? '') === now.claimedAt?.getTime();
  if (isOthers && !hasSeen) return false;
  // เวลาเก็บถึงมิลลิวินาที เพราะแอปส่งเวลาที่เห็นกลับมาเทียบ
  await tx.query(
    `UPDATE pos.tickets SET claimed_device_id = $3, claimed_staff_id = $4,
       claimed_at = date_trunc('milliseconds', clock_timestamp()), rev = $5
     WHERE shop_id = $1 AND id = $2`,
    [shopId, rootId, deviceId, staffId, rev],
  );
  if (isOthers) {
    await audit(tx, {
      shopId,
      deviceId,
      staffId,
      action: 'ticket.take_over',
      entity: 'ticket',
      entityId: rootId,
      before: { register_name: now.registerName, staff_name: now.staffName },
      after: { table_name: now.tableName },
    });
  }
  return true;
}

/** ต้องเรียกหลัง registerAccount เพราะใช้ตัวตรวจสิทธิ์ของกลุ่มนั้น */
export function registerTickets(
  app: FastifyInstance,
  database: Database,
  requireSaved: RequireSaved,
): void {
  const access = { config: { access: 'device' } } as const;

  app.get('/v1/tickets', access, (request) => {
    const device = deviceOf(request);
    const { since, lastSavedOpId } = parseQuery(changesQuery, request.query);
    return database.withShop(device.shopId, async (tx) => {
      await requireSaved(tx, device, lastSavedOpId);
      return readTicketChanges(tx, device.shopId, since);
    });
  });

  app.post('/v1/tickets/:id/claim', access, (request) => {
    const device = deviceOf(request);
    const { id: ticketId } = parse(idParams, request.params);
    const { lastSavedOpId } = parseQuery(lastSavedQuery, request.query);
    const input = parse(claimTicketSchema, request.body);
    return database.withShop(device.shopId, async (tx): Promise<ClaimResult> => {
      await requireSaved(tx, device, lastSavedOpId);
      const isClaimed = await claimTicket(tx, device, { ...input, ticketId });
      return { isClaimed, changes: await readTicketChanges(tx, device.shopId, input.since) };
    });
  });

  app.delete('/v1/tickets/:id/claim', access, (request) => {
    const { shopId, deviceId } = deviceOf(request);
    const { id } = parse(idParams, request.params);
    const { claimedAt } = parseQuery(releaseTicketQuerySchema, request.query);
    return database.withShop(shopId, async (tx) => {
      const rev = await lockTickets(tx, shopId);
      const { rowCount } = await tx.query(
        `UPDATE pos.tickets SET claimed_device_id = NULL, claimed_staff_id = NULL,
           claimed_at = NULL, rev = $4
         WHERE shop_id = $1 AND id = $2 AND claimed_device_id = $3
           AND ($5::timestamptz IS NULL OR claimed_at = $5)`,
        [shopId, await findRoot(tx, shopId, id), deviceId, rev, claimedAt],
      );
      return { isReleased: rowCount === 1 };
    });
  });
}
