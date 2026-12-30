import {
  createRegisterSchema,
  type DeviceProfile,
  DOC_TYPE_LETTERS,
  type DocType,
  documentPrefix,
  type Enrolled,
  enrollmentCodeRequestSchema,
  enrollSchema,
  type Register,
  updateRegisterSchema,
} from '@pos/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError, isShopBusy, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { audit } from './audit.ts';
import { clientNetwork } from './client-network.ts';
import { clearCookie } from './cookies.ts';
import { deviceOf, ownerOf, REVOKED_GRACE_DAYS, setDeviceCookie } from './identity.ts';
import { count, deleteExpired, isFull, type Limit } from './rate-limit.ts';
import { requireNotRecovering } from './recovery-store.ts';
import { createToken, randomDigits } from './secrets.ts';
import { readShopSettings } from './shop-settings.ts';
import { endSession } from './sign-in.ts';
import { parse } from './validate.ts';

const TEN_MINUTES_SECONDS = 10 * 60;
const idParams = z.object({ id: z.guid() });
const noRegister = () => new AppError(404, 'register_not_found', 'ไม่พบจุดคิดเงินนี้');

export function registerDevices(app: FastifyInstance, deps: AccountDeps): void {
  const { database, auth, keyed } = deps;

  app.get('/v1/registers', { config: { access: 'owner' } }, async (request) => {
    const registers = await database.withShop(ownerOf(request).shopId, async (tx) => {
      const { rows } = await tx.query<{
        id: string;
        code: string;
        name: string;
        takes_payment: boolean;
        device_id: string | null;
        label: string;
        enrolled_at: Date;
        last_seen_at: Date | null;
        pending_ops: number;
        previous_devices: Register['previousDevices'];
      }>(
        `SELECT r.id, r.code, r.name, r.takes_payment, d.id AS device_id, d.label, d.enrolled_at, d.last_seen_at,
                d.pending_ops,
                (SELECT coalesce(jsonb_agg(jsonb_build_object(
                   'id', p.id, 'label', p.label, 'lastSeenAt', p.last_seen_at,
                   'pendingOps', p.pending_ops,
                   'acceptedUntil', p.revoked_at + make_interval(days => $1))
                   ORDER BY p.revoked_at DESC), '[]')
                 FROM pos.devices p
                 WHERE p.shop_id = r.shop_id AND p.register_id = r.id
                   AND p.revoked_at > now() - make_interval(days => $1)
                   -- ส่งครบคือแจ้งหลังถูกถอดว่าไม่เหลือแล้ว
                   AND NOT (p.pending_ops = 0 AND p.last_seen_at >= p.revoked_at)
                ) AS previous_devices
         FROM pos.registers r
         LEFT JOIN pos.devices d ON d.shop_id = r.shop_id AND d.register_id = r.id
           AND d.revoked_at IS NULL
         WHERE r.archived_at IS NULL ORDER BY r.code`,
        [REVOKED_GRACE_DAYS],
      );
      return rows.map(
        (row): Register => ({
          id: row.id,
          code: row.code,
          name: row.name,
          takesPayment: row.takes_payment,
          device: row.device_id
            ? {
                id: row.device_id,
                label: row.label,
                enrolledAt: row.enrolled_at.toISOString(),
                lastSeenAt: row.last_seen_at?.toISOString() ?? null,
                pendingOps: row.pending_ops,
              }
            : null,
          previousDevices: row.previous_devices.map((device) => ({
            ...device,
            lastSeenAt: device.lastSeenAt && new Date(device.lastSeenAt).toISOString(),
            acceptedUntil: new Date(device.acceptedUntil).toISOString(),
          })),
        }),
      );
    });
    return { registers };
  });

  app.post('/v1/registers', { config: { access: 'owner-otp' } }, async (request, reply) => {
    const { name } = parse(createRegisterSchema, request.body);
    const { shopId, staffId } = ownerOf(request);
    await requireNotRecovering(auth, shopId);
    const register = await database.withShop(shopId, async (tx) => {
      // ล็อกสาขาไว้ กดพร้อมกันสองครั้งจึงได้คนละเลข
      const { rows: branches } = await tx.query<{ id: string }>(
        'SELECT id FROM pos.branches WHERE archived_at IS NULL ORDER BY id LIMIT 1 FOR UPDATE',
      );
      // รวมจุดที่เลิกใช้แล้ว เพราะเลขจุดอยู่ในเลขเอกสาร จึงใช้ซ้ำไม่ได้
      const { rows } = await tx.query<{ id: string; code: string }>(
        `INSERT INTO pos.registers (shop_id, id, branch_id, code, name)
         SELECT $1, uuidv7(), $2, lpad((max(code::int) + 1)::text, 2, '0'), $3
         FROM pos.registers WHERE branch_id = $2 HAVING max(code::int) < 99
         RETURNING id, code`,
        [shopId, branches[0]?.id, name],
      );
      const added = rows[0];
      if (!added) throw new AppError(409, 'register_limit', 'เพิ่มจุดคิดเงินได้ไม่เกิน 99 จุด');
      await audit(tx, {
        shopId,
        staffId,
        action: 'register.create',
        entity: 'register',
        entityId: added.id,
        after: { code: added.code, name },
      });
      return {
        ...added,
        name,
        takesPayment: true,
        device: null,
        previousDevices: [],
      } satisfies Register;
    });
    return reply.status(201).send(register);
  });

  app.patch('/v1/registers/:id', { config: { access: 'owner' } }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { takesPayment } = parse(updateRegisterSchema, request.body);
    const { shopId, staffId } = ownerOf(request);
    await database.withShop(shopId, async (tx) => {
      // ล็อกร้านไว้ ปิดสองจุดพร้อมกันจึงไม่เหลือร้านที่รับเงินไม่ได้
      await tx.query('SELECT 1 FROM pos.shops WHERE id = $1 FOR NO KEY UPDATE', [shopId]);
      const { rows } = await tx.query<{ id: string; name: string; takes_payment: boolean }>(
        'SELECT id, name, takes_payment FROM pos.registers WHERE archived_at IS NULL',
      );
      const register = rows.find((row) => row.id === id.toLowerCase());
      if (!register) throw noRegister();
      if (register.takes_payment === takesPayment) return;
      if (!takesPayment && !rows.some((row) => row.takes_payment && row !== register)) {
        throw new AppError(409, 'last_paying_register', 'ร้านต้องมีจุดที่รับเงินได้อย่างน้อยหนึ่งจุด');
      }
      await tx.query('UPDATE pos.registers SET takes_payment = $2 WHERE id = $1', [
        register.id,
        takesPayment,
      ]);
      await audit(tx, {
        shopId,
        staffId,
        deviceId: request.identity.device?.deviceId,
        action: 'register.update',
        entity: 'register',
        entityId: register.id,
        before: { name: register.name, takes_payment: register.takes_payment },
        after: { name: register.name, takes_payment: takesPayment },
      });
    });
    return { status: 'ok' };
  });

  app.post('/v1/devices/enrollment-codes', { config: { access: 'owner-otp' } }, async (request) => {
    const { registerId } = parse(enrollmentCodeRequestSchema, request.body);
    const { shopId, staffId } = ownerOf(request);
    await requireNotRecovering(auth, shopId);
    await database.withShop(shopId, (tx) => requireRegister(tx, registerId));

    // ลบรหัสที่หมดอายุเพื่อให้เลขว่าง
    await auth.withAuth(deleteExpired);
    const code = randomDigits(8);
    const expiresAt = await auth.withAuth(async (tx) => {
      await lockCodes(tx, registerId);
      // รหัสเก่าของจุดนี้ใช้ไม่ได้ทันที
      await tx.query(
        `DELETE FROM auth.device_enrollments
         WHERE shop_id = $1 AND register_id = $2 AND used_at IS NULL`,
        [shopId, registerId],
      );
      const { rows } = await tx.query<{ expires_at: Date }>(
        `INSERT INTO auth.device_enrollments (code_hash, shop_id, register_id, created_by, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '10 minutes')
         ON CONFLICT DO NOTHING RETURNING expires_at`,
        [keyed('enroll', code), shopId, registerId, staffId],
      );
      return rows[0]?.expires_at;
    });
    // บังเอิญซ้ำกับรหัสของร้านอื่นที่ยังใช้ได้ โอกาสราวหนึ่งในร้อยล้าน
    if (!expiresAt) throw new AppError(503, 'try_again', 'สร้างรหัสไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');
    return { code, expiresAt: expiresAt.toISOString() };
  });

  app.post('/v1/devices/enroll', { config: { access: 'public' } }, async (request, reply) => {
    const input = parse(enrollSchema, request.body);
    if (request.identity.device?.status === 'active') {
      throw new AppError(409, 'device_enrolled', 'เครื่องนี้จับคู่อยู่แล้ว ต้องให้เจ้าของถอดเครื่องก่อน');
    }
    const target =
      'code' in input ? await useCode(request, input.code) : ownRegister(request, input.registerId);

    await requireNotRecovering(auth, target.shopId);
    // คุกกี้พิสูจน์ว่าเบราว์เซอร์นี้เคยเป็นเครื่องนั้น เครื่องที่ยังใช้อยู่ถูกปฏิเสธไปแล้วข้างบน
    const { device: previous } = request.identity;
    const previousDeviceId = previous?.shopId === target.shopId ? previous.deviceId : null;
    const { deviceId, branchId } = await database
      .withShop(target.shopId, (tx) =>
        replaceDevice(tx, { ...target, label: input.label, previousDeviceId }),
      )
      .catch(async (error: unknown) => {
        // ยังไม่ได้เริ่มจับคู่ ข้อความบอกให้ลองใหม่ รหัสเดิมจึงต้องใช้ได้อีก
        if ('code' in input && isShopBusy(error)) await returnCode(target.registerId, input.code);
        throw error;
      });
    const { token, hash } = createToken();
    await auth.withAuth(async (tx) => {
      await tx.query(
        'INSERT INTO auth.device_credentials (token_hash, shop_id, device_id) VALUES ($1, $2, $3)',
        [hash, target.shopId, deviceId],
      );
      // คนขายรับเครื่องต่อได้โดยไม่ได้สิทธิ์เจ้าของติดไป
      await endSession(tx, request);
    });
    clearCookie(reply, 'session');
    setDeviceCookie(reply, token);
    const body: Enrolled = {
      shopId: target.shopId,
      branchId,
      registerId: target.registerId,
      deviceId,
    };
    return reply.status(201).send(body);
  });

  type Target = { shopId: string; registerId: string; staffId: string | null };

  function ownRegister(request: FastifyRequest, registerId: string): Target {
    const { owner } = request.identity;
    if (!owner?.shop || owner.method !== 'otp') {
      throw new AppError(401, 'owner_required', 'กรุณาเข้าใช้ด้วยเบอร์โทรของเจ้าของก่อน');
    }
    return { ...owner.shop, registerId };
  }

  async function useCode(request: FastifyRequest, code: string): Promise<Target> {
    const outcome = await auth.withAuth(async (tx) => {
      const limits: Limit[] = [
        {
          bucket: keyed('enroll-ip', clientNetwork(request.clientIp)),
          max: 10,
          seconds: TEN_MINUTES_SECONDS,
        },
        { bucket: keyed('enroll-total'), max: 300, seconds: TEN_MINUTES_SECONDS },
      ];
      for (const [index, limit] of limits.entries()) {
        if (await isFull(tx, limit)) return index === 0 ? 'limit' : 'total';
      }
      // คำสั่งเดียวทั้งตรวจและใช้ สองเครื่องส่งพร้อมกันจึงสำเร็จเครื่องเดียว
      const { rows } = await tx.query<{ shop_id: string; register_id: string; created_by: string }>(
        `UPDATE auth.device_enrollments SET used_at = now()
         WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now()
         RETURNING shop_id, register_id, created_by`,
        [keyed('enroll', code)],
      );
      if (rows[0]) return rows[0];
      for (const limit of limits) await count(tx, limit.bucket, limit.seconds);
      return 'wrong';
    });
    if (typeof outcome === 'object') {
      const { shop_id: shopId, register_id: registerId, created_by: staffId } = outcome;
      return { shopId, registerId, staffId };
    }
    if (outcome === 'wrong') {
      throw new AppError(400, 'code_wrong', 'รหัสไม่ถูกต้องหรือหมดอายุ กรุณาขอรหัสใหม่จากเจ้าของ');
    }
    if (outcome === 'total') request.log.error('too many wrong enrollment codes');
    throw new AppError(429, 'code_limit', 'ใส่รหัสผิดหลายครั้งเกินไป กรุณารอ 10 นาที');
  }

  /** ไม่คืนถ้าเจ้าของขอรหัสใหม่ไปแล้ว เพราะรหัสใหม่ทำให้รหัสเก่าใช้ไม่ได้ */
  async function returnCode(registerId: string, code: string): Promise<void> {
    await auth.withAuth(async (tx) => {
      await lockCodes(tx, registerId);
      await tx.query(
        `UPDATE auth.device_enrollments AS e SET used_at = NULL
         WHERE code_hash = $1 AND NOT EXISTS (
           SELECT 1 FROM auth.device_enrollments newer
           WHERE newer.shop_id = e.shop_id AND newer.register_id = e.register_id
             AND newer.expires_at > e.expires_at)`,
        [keyed('enroll', code)],
      );
    });
  }

  app.post('/v1/devices/:id/revoke', { config: { access: 'owner-otp' } }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { shopId, staffId } = ownerOf(request);
    await requireNotRecovering(auth, shopId);
    await database.withShop(shopId, async (tx) => {
      const { rows } = await tx.query<{ label: string; pending_ops: number; revoked: boolean }>(
        `SELECT label, pending_ops, revoked_at IS NOT NULL AS revoked FROM pos.devices
         WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const device = rows[0];
      if (!device) throw new AppError(404, 'device_not_found', 'ไม่พบเครื่องนี้');
      if (device.revoked) return;
      await tx.query('UPDATE pos.devices SET revoked_at = now() WHERE id = $1', [id]);
      await audit(tx, {
        shopId,
        staffId,
        deviceId: id,
        action: 'device.revoke',
        entity: 'device',
        entityId: id,
        before: { label: device.label, pending_ops: device.pending_ops },
      });
    });
    return { status: 'ok' };
  });

  app.get('/v1/device', { config: { access: 'device' } }, async (request) => {
    const { shopId, deviceId, registerId } = deviceOf(request);
    return database.withShop(shopId, async (tx): Promise<DeviceProfile> => {
      const { rows } = await tx.query<{
        profile: Omit<DeviceProfile, 'staff'>;
        settings: unknown;
      }>(
        `SELECT s.settings, jsonb_build_object(
           'shop', jsonb_build_object('id', s.id, 'name', s.name, 'businessType', s.business_type),
           'register', jsonb_build_object('id', r.id, 'branchId', r.branch_id,
             'code', r.code, 'name', r.name),
           'device', jsonb_build_object('id', d.id, 'label', d.label)) AS profile
         FROM pos.shops s
         JOIN pos.registers r ON r.shop_id = s.id AND r.id = $1
         JOIN pos.devices d ON d.shop_id = s.id AND d.id = $2`,
        [registerId, deviceId],
      );
      const { rows: staff } = await tx.query<DeviceProfile['staff'][number]>(
        `SELECT id, name, role, pin_hash AS "pinHash" FROM pos.staff
         WHERE archived_at IS NULL ORDER BY role DESC, id`,
      );
      if (!rows[0]) throw new Error('ไม่พบข้อมูลของเครื่อง');
      const { profile, settings } = rows[0];
      return { ...profile, shop: { ...profile.shop, ...readShopSettings(settings) }, staff };
    });
  });
}

/** ออกและคืนรหัสของจุดคิดเงินทีละคำสั่ง */
const lockCodes = (tx: ShopTransaction, registerId: string) =>
  tx.query("SELECT pg_advisory_xact_lock(hashtextextended('enroll:' || $1, 0))", [
    registerId.toLowerCase(),
  ]);

async function requireRegister(tx: ShopTransaction, registerId: string, lock = false) {
  const { rows } = await tx.query<{ branch_id: string }>(
    `SELECT branch_id FROM pos.registers WHERE id = $1 AND archived_at IS NULL ${lock ? 'FOR UPDATE' : ''}`,
    [registerId],
  );
  if (!rows[0]) throw noRegister();
  return rows[0].branch_id;
}

/** จุดคิดเงินมีเครื่องที่ใช้งานได้เครื่องเดียว เครื่องเดิมจึงถูกถอดในการบันทึกเดียวกัน */
async function replaceDevice(
  tx: ShopTransaction,
  target: {
    shopId: string;
    registerId: string;
    staffId: string | null;
    label: string;
    previousDeviceId: string | null;
  },
): Promise<{ deviceId: string; branchId: string }> {
  const { shopId, registerId, staffId, label, previousDeviceId } = target;
  const branchId = await requireRegister(tx, registerId, true);
  const { rows: replaced } = await tx.query<{ id: string; label: string; pending_ops: number }>(
    `UPDATE pos.devices SET revoked_at = now() WHERE register_id = $1 AND revoked_at IS NULL
     RETURNING id, label, pending_ops`,
    [registerId],
  );
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO pos.devices (shop_id, id, register_id, label, last_seen_at, previous_device_id)
     VALUES ($1, uuidv7(), $2, $3, now(), $4) RETURNING id`,
    [shopId, registerId, label, previousDeviceId],
  );
  const deviceId = rows[0]?.id ?? '';
  await addDocSeries(tx, { shopId, registerId, deviceId });
  await audit(tx, {
    shopId,
    staffId,
    deviceId,
    action: 'device.enroll',
    entity: 'device',
    entityId: deviceId,
    before: { replaced: replaced[0] ?? null },
    after: { label, register_id: registerId },
  });
  return { deviceId, branchId };
}

/** กู้ฐานข้อมูลแล้วไม่รู้ว่าชุดเลขไหนออกไปหลังเวลาสำรอง จึงข้ามไปเท่านี้ต่อการกู้หนึ่งครั้ง (ADR A11-02) */
const SKIPPED_PER_RESTORE = 5;

/**
 * ชุดเลขครบทุกชนิดเอกสาร เครื่องจึงออกเอกสารได้ตอนไม่มีเน็ต (ADR A5-01)
 * นับเครื่องที่เคยจับคู่จุดนี้ทั้งหมด โดยผู้เรียกล็อกจุดคิดเงินไว้แล้ว ตัวอักษรจึงไม่ซ้ำ
 */
async function addDocSeries(
  tx: ShopTransaction,
  { shopId, registerId, deviceId }: { shopId: string; registerId: string; deviceId: string },
): Promise<void> {
  const { rows } = await tx.query<{ code: string; installation: number; restores: number }>(
    `SELECT r.code, (SELECT count(*)::int FROM pos.devices WHERE register_id = r.id) AS installation,
       (SELECT coalesce(max(restore_no), 0)
          - coalesce(max(restore_no) FILTER (WHERE recorded_at < s.created_at), 0)
        FROM ref.restores) AS restores
     FROM pos.registers r JOIN pos.shops s ON s.id = r.shop_id WHERE r.id = $1`,
    [registerId],
  );
  const register = rows[0];
  if (!register) throw noRegister();
  const installation = register.installation + register.restores * SKIPPED_PER_RESTORE;
  const types = Object.keys(DOC_TYPE_LETTERS) as DocType[];
  await tx.query(
    `INSERT INTO pos.doc_series (shop_id, id, register_id, device_id, doc_type, prefix)
     SELECT $1, uuidv7(), $2, $3, doc_type, prefix
     FROM unnest($4::text[], $5::text[]) AS series (doc_type, prefix)`,
    [
      shopId,
      registerId,
      deviceId,
      types,
      types.map((type) => documentPrefix(type, register.code, installation)),
    ],
  );
}
