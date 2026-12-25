import { type Me, otpRequestSchema, otpVerifySchema, ownerPinSchema, verifyPin } from '@pos/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { clientNetwork } from './client-network.ts';
import { clearCookie, readCookie, setCookie } from './cookies.ts';
import { deviceOf } from './identity.ts';
import { clear, count, deleteExpired, hit, isFull, type Limit } from './rate-limit.ts';
import { createToken, hashToken, type Keyed, randomDigits, sameBytes } from './secrets.ts';
import { parse } from './validate.ts';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** เจ้าของบนเครื่องตัวเอง */
const PERSONAL_SESSION_SECONDS = 30 * DAY;
/** เจ้าของบนเครื่องขายที่คนอื่นใช้ร่วม */
const DEVICE_SESSION_SECONDS = 30 * MINUTE;

/** จำเบราว์เซอร์ที่เคยยืนยันเบอร์แล้วนานเท่าที่ Chrome ยอม */
const KNOWN_BROWSER_SECONDS = 400 * DAY;
const knownBrowser = (keyed: Keyed, phone: string) =>
  keyed('known-browser', phone).toString('base64url');

/**
 * โควตารหัส SMS ของเบอร์หนึ่งแยกเป็นกอง คนนอกหรือคนขายที่รู้เบอร์จึงใช้โควตาบนมือถือของเจ้าของหมดไม่ได้
 * known คือเบราว์เซอร์ที่เคยยืนยันเบอร์นี้ ส่วนเครื่องขายของร้านที่เบอร์นี้เป็นเจ้าของมีกองของตัวเอง
 */
async function quotaOf(
  tx: ShopTransaction,
  keyed: Keyed,
  request: FastifyRequest,
  phone: string,
): Promise<string> {
  const { device } = request.identity;
  // ดูเครื่องขายก่อนคุกกี้ เพราะมือถือเจ้าของที่กลายเป็นเครื่องขายยังมีคุกกี้ แต่คนขายใช้ร่วมแล้ว
  if (device?.status !== 'active') {
    const cookie = readCookie(request, 'known') ?? '';
    const known = sameBytes(Buffer.from(cookie), Buffer.from(knownBrowser(keyed, phone)));
    return known ? 'known' : 'stranger';
  }
  const { rowCount } = await tx.query(
    `SELECT 1 FROM auth.memberships m JOIN auth.accounts a ON a.id = m.account_id
     WHERE a.phone_e164 = $1 AND m.shop_id = $2`,
    [phone, device.shopId],
  );
  return rowCount ? `device:${device.deviceId}` : 'stranger';
}

const wrongCodesPerPhone = (keyed: Keyed, quota: string, phone: string): Limit => ({
  bucket: keyed('otp-wrong', quota, phone),
  max: 20,
  seconds: DAY,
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
  const seconds = device ? DEVICE_SESSION_SECONDS : PERSONAL_SESSION_SECONDS;
  await tx.query(
    `INSERT INTO auth.sessions (token_hash, account_id, method, shop_id, device_id, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))`,
    [hash, accountId, method, device?.shopId ?? null, device?.deviceId ?? null, seconds],
  );
  return { hash, setSession: (reply: FastifyReply) => setCookie(reply, 'session', token, seconds) };
}

export async function endSession(tx: ShopTransaction, request: FastifyRequest): Promise<void> {
  const token = readCookie(request, 'session');
  if (!token) return;
  await revokeSession(tx, hashToken(token));
}

const revokeSession = (tx: ShopTransaction, hash: Buffer) =>
  tx.query('UPDATE auth.sessions SET revoked_at = now() WHERE token_hash = $1', [hash]);

/** เปลี่ยน PIN เจ้าของแล้ว ทุกเครื่องที่เจ้าของเคยเข้าใช้ต้องยืนยันใหม่ ใช้ตัดมือถือที่หายด้วย */
export async function endOtherSessions(
  tx: ShopTransaction,
  request: FastifyRequest,
  accountId: string,
): Promise<void> {
  await tx.query(
    `UPDATE auth.sessions SET revoked_at = now()
     WHERE account_id = $1 AND revoked_at IS NULL AND token_hash <> $2`,
    [accountId, hashToken(readCookie(request, 'session') ?? '')],
  );
}

export function registerSignIn(app: FastifyInstance, deps: AccountDeps): void {
  const { database, auth, keyed, sendSms, otpDailyLimit } = deps;

  app.post('/v1/auth/otp', { config: { access: 'public' } }, async (request) => {
    const { phone } = parse(otpRequestSchema, request.body);
    const code = randomDigits(6);
    await auth.withAuth(deleteExpired);
    const outcome = await auth.withAuth(async (tx) => {
      // เพดานทั้งระบบอยู่ท้ายสุด คำขอที่ติดเพดานอื่นจึงไม่กินโควตาของทุกคน
      // และ IP อยู่แรกสุด IP ที่ติดเพดานแล้วจึงใช้โควตาของเบอร์คนอื่นไม่ได้
      const quota = await quotaOf(tx, keyed, request, phone);
      const cooldown = keyed('otp-cooldown', quota, phone);
      const network = keyed('otp-ip', clientNetwork(request.ip));
      if (!(await hit(tx, { bucket: network, max: 30, seconds: HOUR })))
        return { blocked: 'limit' } as const;
      if (!(await hit(tx, { bucket: cooldown, max: 1, seconds: MINUTE })))
        return { blocked: 'cooldown' } as const;
      const perPhone: Limit[] = [
        { bucket: keyed('otp-hour', quota, phone), max: 5, seconds: HOUR },
        { bucket: keyed('otp-day', quota, phone), max: 10, seconds: DAY },
      ];
      for (const limit of perPhone) {
        if (!(await hit(tx, limit))) return { blocked: 'limit' } as const;
      }
      const total = { bucket: keyed('otp-total'), max: otpDailyLimit, seconds: DAY };
      if (!(await hit(tx, total))) return { blocked: 'total' } as const;

      const { rows } = await tx.query<{ id: string }>('SELECT uuidv7() AS id');
      const id = rows[0]?.id ?? '';
      await tx.query(
        `INSERT INTO auth.otp_challenges (id, phone_e164, code_hash, expires_at)
         VALUES ($1, $2, $3, now() + interval '5 minutes')`,
        [id, phone, keyed('otp', id, code).toString('hex')],
      );
      return { id, cooldown };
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
      // ข้อความของผู้ให้บริการอาจมีเบอร์โทร จึงเก็บแค่ชนิด
      request.log.error({ reason: error instanceof Error ? error.name : 'unknown' }, 'sms failed');
      // ผู้ใช้ไม่ได้รหัส จึงไม่ต้องรอครบนาที แต่ยังนับในเพดานรายชั่วโมง
      await auth.withAuth((tx) => clear(tx, [outcome.cooldown]));
      throw new AppError(502, 'sms_failed', 'ส่ง SMS ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');
    }
    return { challengeId: outcome.id };
  });

  app.post('/v1/auth/otp/verify', { config: { access: 'public' } }, async (request, reply) => {
    const { challengeId: id, code } = parse(otpVerifySchema, request.body);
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
      const wrong = wrongCodesPerPhone(keyed, await quotaOf(tx, keyed, request, phone), phone);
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
      const session = { accountId: account.id, method: 'otp', device: boundDevice } as const;
      return { ...(await startSession(tx, session)), phone };
    });

    if (typeof outcome === 'object') {
      outcome.setSession(reply);
      // เครื่องขายใช้ร่วมกันหลายคน จึงจำเฉพาะเครื่องส่วนตัว
      if (!boundDevice) {
        setCookie(reply, 'known', knownBrowser(keyed, outcome.phone), KNOWN_BROWSER_SECONDS);
      }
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
    const { staffId, pin } = parse(ownerPinSchema, request.body);
    const device = deviceOf(request);
    const wrongPin = new AppError(400, 'pin_wrong', 'PIN ไม่ถูกต้อง');
    const readOwner = () =>
      database.withShop(device.shopId, async (tx) => {
        const { rows } = await tx.query<{ account_id: string; pin_hash: string }>(
          `SELECT account_id, pin_hash FROM pos.staff
           WHERE id = $1 AND role = 'owner' AND account_id IS NOT NULL AND archived_at IS NULL`,
          [staffId],
        );
        return rows[0];
      });
    const owner = await readOwner();
    if (!owner) throw wrongPin;

    // นับว่าผิดไว้ก่อนตรวจ แล้วค่อยคืนเมื่อถูก การยิงพร้อมกันหลายคำขอจึงไม่ได้ลองเกินเพดาน
    const { wrong, pause } = pinBuckets(keyed, device.shopId, staffId);
    const attempt = await auth.withAuth(async (tx) => {
      if (await isFull(tx, { bucket: wrong, max: 20, seconds: DAY })) return 'limit';
      if (await isFull(tx, { bucket: pause, max: 1, seconds: MINUTE })) return 'pause';
      if ((await count(tx, wrong, DAY)) % 5 === 0) await count(tx, pause, MINUTE);
      return 'allowed';
    });
    if (attempt === 'limit') {
      throw new AppError(429, 'pin_limit', 'ใส่ PIN ผิดหลายครั้งเกินไป กรุณายืนยันด้วยรหัสทาง SMS');
    }
    if (attempt === 'pause') {
      throw new AppError(429, 'pin_pause', 'ใส่ PIN ผิด 5 ครั้ง กรุณารอ 1 นาที');
    }
    if (!(await verifyPin(pin, owner.pin_hash))) throw wrongPin;

    const session = await auth.withAuth(async (tx) => {
      await tx.query('UPDATE auth.rate_limits SET hits = greatest(hits - 1, 0) WHERE bucket = $1', [
        wrong,
      ]);
      await clear(tx, [pause]);
      await endSession(tx, request);
      return startSession(tx, { accountId: owner.account_id, method: 'pin', device });
    });
    // PIN อาจเพิ่งถูกเปลี่ยนระหว่างที่ตรวจ การเปลี่ยน PIN ยกเลิก session หลังบันทึก
    // จึงอ่านซ้ำหลังเริ่ม session แล้วไม่มีช่วงที่ PIN เก่าหลุดผ่าน
    if ((await readOwner())?.pin_hash !== owner.pin_hash) {
      await auth.withAuth((tx) => revokeSession(tx, session.hash));
      throw wrongPin;
    }
    session.setSession(reply);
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
        shopId: device.shopId,
        deviceId: device.deviceId,
        registerId: device.registerId,
      },
      owner: owner && {
        method: owner.method,
        expiresAt: owner.expiresAt.toISOString(),
        shop: shop && name ? { id: shop.shopId, name } : null,
        operator: owner.operator !== null,
      },
    };
  });
}
