import {
  createStaffSchema,
  hashPin,
  type ListedStaff,
  pinSchema,
  type Staff,
  staffQuerySchema,
  updateStaffSchema,
} from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { audit } from './audit.ts';
import { ownerOf } from './identity.ts';
import { requireNotRecovering } from './recovery-store.ts';
import { clearPinAttempts, endOtherSessions } from './sign-in.ts';
import { parse, parseQuery } from './validate.ts';

const idParams = z.object({ id: z.guid() });

export function registerStaff(app: FastifyInstance, deps: AccountDeps): void {
  const { database, auth, keyed } = deps;

  app.get('/v1/staff', { config: { access: 'owner' } }, async (request) => {
    const { includeArchived } = parseQuery(staffQuerySchema, request.query);
    const staff = await database.withShop(ownerOf(request).shopId, async (tx) => {
      const { rows } = await tx.query<ListedStaff>(
        `SELECT id, name, role, archived_at IS NOT NULL AS archived FROM pos.staff
         WHERE archived_at IS NULL OR $1 ORDER BY archived, role DESC, id`,
        [includeArchived === 'true'],
      );
      return rows;
    });
    return { staff };
  });

  app.post('/v1/staff', { config: { access: 'owner' } }, async (request, reply) => {
    const { name, pin } = parse(createStaffSchema, request.body);
    const { shopId, staffId } = ownerOf(request);
    const pinHash = await hashPin(pin);
    const staff = await database.withShop(shopId, async (tx): Promise<Staff> => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO pos.staff (shop_id, id, name, role, pin_hash)
         VALUES ($1, uuidv7(), $2, 'cashier', $3) RETURNING id`,
        [shopId, name, pinHash],
      );
      const id = rows[0]?.id ?? '';
      await audit(tx, {
        shopId,
        staffId,
        deviceId: request.identity.device?.deviceId,
        action: 'staff.create',
        entity: 'staff',
        entityId: id,
        after: { name, role: 'cashier' },
      });
      return { id, name, role: 'cashier' };
    });
    return reply.status(201).send(staff);
  });

  app.patch('/v1/staff/:id', { config: { access: 'owner' } }, async (request) => {
    const { id } = parse(idParams, request.params);
    const change = parse(updateStaffSchema, request.body);
    const { shopId, staffId, accountId, method } = ownerOf(request);
    if (change.pin !== undefined && id === staffId) await requireNotRecovering(auth, shopId);
    // คิด hash ก่อนเปิด transaction เพราะใช้เวลานาน
    const pinHash = change.pin === undefined ? null : await hashPin(change.pin);

    // จบ session อื่นทั้งก่อนและหลังบันทึก ถ้าล่มกลางทาง session จาก PIN เก่าก็ไม่ค้าง
    const endOthers = () => auth.withAuth((tx) => endOtherSessions(tx, request, accountId));
    if (pinHash && id === staffId && method === 'otp') {
      parse(pinSchema('owner'), change.pin);
      await endOthers();
    }
    const updated = await database.withShop(shopId, async (tx): Promise<Staff> => {
      const { rows } = await tx.query<Staff>(
        `SELECT id, name, role FROM pos.staff WHERE id = $1 AND archived_at IS NULL FOR UPDATE`,
        [id],
      );
      const before = rows[0];
      if (!before) throw new AppError(404, 'staff_not_found', 'ไม่พบพนักงานคนนี้');
      if (before.role === 'owner') {
        if (change.archived) throw new AppError(409, 'last_owner', 'ร้านต้องมีเจ้าของอย่างน้อยหนึ่งคน');
        if (method !== 'otp') {
          throw new AppError(403, 'otp_required', 'แก้ข้อมูลเจ้าของต้องยืนยันด้วยรหัสทาง SMS');
        }
      }
      if (change.pin !== undefined) parse(pinSchema(before.role), change.pin);
      const name = change.name ?? before.name;
      await tx.query(
        `UPDATE pos.staff SET name = $2, pin_hash = coalesce($3, pin_hash),
           archived_at = CASE WHEN $4 THEN now() END WHERE id = $1`,
        [id, name, pinHash, change.archived ?? false],
      );
      await audit(tx, {
        shopId,
        staffId,
        deviceId: request.identity.device?.deviceId,
        action: change.archived ? 'staff.archive' : 'staff.update',
        entity: 'staff',
        entityId: id,
        before: { name: before.name },
        after: { name, pin_changed: pinHash !== null },
      });
      return { ...before, name };
    });

    if (pinHash && updated.role === 'owner') {
      await endOthers();
      await auth.withAuth((tx) => clearPinAttempts(tx, keyed, shopId, id));
    }
    return updated;
  });
}
