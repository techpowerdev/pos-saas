import { type Me, otpRequestSchema, otpVerifySchema, ownerPinSchema, verifyPin } from '@pos/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { clearCookie, readCookie, setCookie } from './cookies.ts';
import { deviceOf } from './identity.ts';
import { clear, count, hit, isFull, type Limit } from './rate-limit.ts';
import { createToken, hashToken, type Keyed, randomDigits, sameBytes } from './secrets.ts';
import { parse } from './validate.ts';

const minute = 60;
const hour = 60 * minute;
const day = 24 * hour;
/** เจ้าของบนเครื่องตัวเอง */
const personalSessionSeconds = 30 * day;
/** เจ้าของบนเครื่องขายที่คนอื่นใช้ร่วม */
const deviceSessionSeconds = 30 * minute;

const wrongCodesPerPhone = (keyed: Keyed, phone: string): Limit => ({
  bucket: keyed('otp-wrong', phone),
  max: 20,
  seconds: day,
});
const pinBuckets = (keyed: Keyed, shopId: string, staffId: string) => ({
  wrong: keyed('pin-wrong', shopId, staffId),
  pause: keyed('pin-pause', shopId, staffId),
});

/** ตั้ง PIN ใหม่ด้วยรหัส SMS แล้ว ให้เริ่มนับใหม่ */
export const clearPinAttempts = (
  tx: ShopTransaction,
  keyed: Keyed,
  shopId: string,
  staffId: string,
) => clear(tx, Object.values(pinBuckets(keyed, shopId, staffId)));

type NewSession = {
  accountId: string;
  method: 'otp' | 'pin';
  device: { shopId: string; deviceId: string } | null;
};

async function startSession(tx: ShopTransaction, { accountId, method, device }: NewSession) {
  const { token, hash } = createToken();
  const seconds = device ? deviceSessionSeconds : personalSessionSeconds;
  await tx.query(
    `INSERT INTO auth.sessions (token_hash, account_id, method, shop_id, device_id, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))`,
    [hash, accountId, method, device?.shopId ?? null, device?.deviceId ?? null, seconds],
  );
  return (reply: FastifyReply) => setCookie(reply, 'session', token, seconds);
}

export async function endSession(tx: ShopTransaction, request: FastifyRequest): Promise<void> {
  const token = readCookie(request, 'session');
  if (!token) return;
  await tx.query('UPDATE auth.sessions SET revoked_at = now() WHERE token_hash = $1', [
    hashToken(token),
  ]);
}

export function registerSignIn(app: FastifyInstance, deps: AccountDeps): void {
  const { database, auth, keyed, sendSms, otpDailyLimit } = deps;

  app.post('/v1/auth/otp', { config: { access: 'public' } }, async (request) => {
    const { phone } = parse(otpRequestSchema, request.body);
    const code = randomDigits(6);
    const cooldown = keyed('otp-cooldown', phone);
    const outcome = await auth.withAuth(async (tx) => {
      // เพดานทั้งระบบอยู่ท้ายสุด คำขอที่ติดเพดานอื่นจึงไม่กินโควตาของทุกคน
      const limits: Limit[] = [
        { bucket: cooldown, max: 1, seconds: minute },
        { bucket: keyed('otp-hour', phone), max: 5, seconds: hour },
        { bucket: keyed('otp-day', phone), max: 10, seconds: day },
        { bucket: keyed('otp-ip', request.ip), max: 30, seconds: hour },
      ];
      for (const [index, limit] of limits.entries()) {
        if (!(await hit(tx, limit)))
          return { blocked: index === 0 ? 'cooldown' : 'limit' } as const;
      }
      const total = { bucket: keyed('otp-total'), max: otpDailyLimit, seconds: day };
      if (!(await hit(tx, total))) return { blocked: 'total' } as const;

      await tx.query(`DELETE FROM auth.otp_challenges WHERE expires_at < now() - interval '1 day'`);
      await tx.query('DELETE FROM auth.rate_limits WHERE expires_at < now()');
      const { rows } = await tx.query<{ id: string }>('SELECT uuidv7() AS id');
      const id = rows[0]?.id ?? '';
      await tx.query(
        `INSERT INTO auth.otp_challenges (id, phone_e164, code_hash, expires_at)
         VALUES ($1, $2, $3, now() + interval '5 minutes')`,
        [id, phone, keyed('otp', id, code).toString('hex')],
      );
      return { id };
    });

    if ('blocked' in outcome) {
      if (outcome.blocked === 'cooldown') {
        throw new AppError(429, 'otp_cooldown', 'เพิ่งส่งรหัสไป กรุณารอ 1 นาทีแล้วขอใหม่');
      }
      if (outcome.blocked === 'total') request.log.error('daily otp limit reached');
      throw new AppError(429, 'otp_limit', 'ขอรหัสบ่อยเกินไป กรุณาลองใหม่ภายหลัง');
    }
    try {
      await sendSms(phone, `รหัสเข้าใช้ POS คือ ${code} ใช้ได้ 5 นาที ห้ามบอกใคร`);
    } catch (error) {
      request.log.error({ err: error }, 'sms failed');
      // ผู้ใช้ไม่ได้รหัส จึงไม่ต้องรอครบนาที แต่ยังนับในเพดานรายชั่วโมง
      await auth.withAuth((tx) => clear(tx, [cooldown]));
      throw new AppError(502, 'sms_failed', 'ส่ง SMS ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');
    }
    return { challenge_id: outcome.id };
  });

  app.post('/v1/auth/otp/verify', { config: { access: 'public' } }, async (request, reply) => {
    const { challenge_id: id, code } = parse(otpVerifySchema, request.body);
    const { device } = request.identity;
    const boundDevice = device?.status === 'active' ? device : null;

    // คืนผลแทนการ throw เพราะจำนวนครั้งที่ผิดต้องถูกบันทึก
    const outcome = await auth.withAuth(async (tx) => {
      const { rows } = await tx.query<{ phone_e164: string; code_hash: string; usable: boolean }>(
        `SELECT phone_e164, code_hash,
                used_at IS NULL AND expires_at > now() AND attempts < 5 AS usable
         FROM auth.otp_challenges WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const challenge = rows[0];
      if (!challenge?.usable) return 'expired';
      const phone = challenge.phone_e164;
      const wrong = wrongCodesPerPhone(keyed, phone);
      if (await isFull(tx, wrong)) return 'limit';
      if (!sameBytes(Buffer.from(challenge.code_hash, 'hex'), keyed('otp', id, code))) {
        await count(tx, wrong.bucket, wrong.seconds);
        await tx.query('UPDATE auth.otp_challenges SET attempts = attempts + 1 WHERE id = $1', [
          id,
        ]);
        return 'wrong';
      }
      await tx.query('UPDATE auth.otp_challenges SET used_at = now() WHERE id = $1', [id]);

      if (!boundDevice) {
        // เบอร์ใหม่ได้บัญชีใหม่ เบอร์เดิมได้บัญชีเดิม
        await tx.query(
          `INSERT INTO auth.accounts (id, phone_e164) VALUES (uuidv7(), $1)
           ON CONFLICT (phone_e164) DO NOTHING`,
          [phone],
        );
      }
      const account = (
        await tx.query<{ id: string; disabled: boolean; member: boolean }>(
          `SELECT id, disabled_at IS NOT NULL AS disabled,
                  EXISTS (SELECT 1 FROM auth.memberships m
                          WHERE m.account_id = a.id AND m.shop_id = $2) AS member
           FROM auth.accounts a WHERE phone_e164 = $1`,
          [phone, boundDevice?.shopId ?? null],
        )
      ).rows[0];
      if (boundDevice && !account?.member) return 'other_shop';
      if (!account || account.disabled) return 'disabled';
      await endSession(tx, request);
      return startSession(tx, { accountId: account.id, method: 'otp', device: boundDevice });
    });

    if (typeof outcome === 'function') {
      outcome(reply);
      return { status: 'ok' };
    }
    throw {
      expired: new AppError(400, 'otp_expired', 'รหัสนี้ใช้ไม่ได้แล้ว กรุณาขอรหัสใหม่'),
      wrong: new AppError(400, 'otp_wrong', 'รหัสไม่ถูกต้อง กรุณาดู SMS ล่าสุดแล้วลองใหม่'),
      limit: new AppError(429, 'otp_limit', 'ใส่รหัสผิดหลายครั้งเกินไป กรุณาลองใหม่พรุ่งนี้'),
      other_shop: new AppError(403, 'other_shop', 'เบอร์นี้ไม่ใช่เจ้าของร้านที่ใช้เครื่องนี้'),
      disabled: new AppError(403, 'account_disabled', 'บัญชีนี้ถูกปิด กรุณาติดต่อผู้ดูแลระบบ'),
    }[outcome];
  });

  app.post('/v1/auth/pin', { config: { access: 'device' } }, async (request, reply) => {
    const { staff_id: staffId, pin } = parse(ownerPinSchema, request.body);
    const device = deviceOf(request);
    const wrongPin = new AppError(400, 'pin_wrong', 'PIN ไม่ถูกต้อง');
    const owner = await database.withShop(device.shopId, async (tx) => {
      const { rows } = await tx.query<{ account_id: string; pin_hash: string }>(
        `SELECT account_id, pin_hash FROM pos.staff
         WHERE id = $1 AND role = 'owner' AND account_id IS NOT NULL AND archived_at IS NULL`,
        [staffId],
      );
      return rows[0];
    });
    if (!owner) throw wrongPin;

    // นับว่าผิดไว้ก่อนตรวจ แล้วค่อยคืนเมื่อถูก การยิงพร้อมกันหลายคำขอจึงไม่ได้ลองเกินเพดาน
    const { wrong, pause } = pinBuckets(keyed, device.shopId, staffId);
    const attempt = await auth.withAuth(async (tx) => {
      if (await isFull(tx, { bucket: wrong, max: 20, seconds: day })) return 'limit';
      if (await isFull(tx, { bucket: pause, max: 1, seconds: minute })) return 'pause';
      if ((await count(tx, wrong, day)) % 5 === 0) await count(tx, pause, minute);
      return 'allowed';
    });
    if (attempt === 'limit') {
      throw new AppError(429, 'pin_limit', 'ใส่ PIN ผิดหลายครั้งเกินไป กรุณายืนยันด้วยรหัสทาง SMS');
    }
    if (attempt === 'pause') {
      throw new AppError(429, 'pin_pause', 'ใส่ PIN ผิด 5 ครั้ง กรุณารอ 1 นาที');
    }
    if (!(await verifyPin(pin, owner.pin_hash))) throw wrongPin;

    const setSession = await auth.withAuth(async (tx) => {
      await tx.query('UPDATE auth.rate_limits SET hits = greatest(hits - 1, 0) WHERE bucket = $1', [
        wrong,
      ]);
      await clear(tx, [pause]);
      await endSession(tx, request);
      return startSession(tx, { accountId: owner.account_id, method: 'pin', device });
    });
    setSession(reply);
    return { status: 'ok' };
  });

  app.post('/v1/auth/logout', { config: { access: 'public' } }, async (request, reply) => {
    await auth.withAuth((tx) => endSession(tx, request));
    clearCookie(reply, 'session');
    return { status: 'ok' };
  });

  app.get('/v1/me', { config: { access: 'public' } }, async (request): Promise<Me> => {
    const { device, owner } = request.identity;
    const shop = owner?.shop;
    const name =
      shop &&
      (await database.withShop(
        shop.shopId,
        async (tx) =>
          (
            await tx.query<{ name: string }>('SELECT name FROM pos.shops')
          ).rows[0]?.name,
      ));
    return {
      device: device && {
        status: device.status,
        shop_id: device.shopId,
        device_id: device.deviceId,
        register_id: device.registerId,
      },
      owner: owner && {
        method: owner.method,
        expires_at: owner.expiresAt.toISOString(),
        shop: shop && name ? { id: shop.shopId, name } : null,
      },
    };
  });
}
