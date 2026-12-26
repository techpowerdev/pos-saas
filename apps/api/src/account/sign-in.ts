import {
  type Me,
  otpRequestSchema,
  otpVerifySchema,
  ownerPinSchema,
  phoneEnd,
  type SignInResult,
  verifyPin,
} from '@pos/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { clearCookie, readCookie, setCookie } from './cookies.ts';
import { deviceOf } from './identity.ts';
import { checkOtp, knownBrowser, otpError, sendOtp, useOtp } from './otp.ts';
import { lockPhoneChange, restorePhone } from './phone-change.ts';
import { clear, count, isFull } from './rate-limit.ts';
import { createToken, hashToken, type Keyed } from './secrets.ts';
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

/** จำเบราว์เซอร์ที่ยืนยันเบอร์นี้แล้ว ใช้แยกโควตารหัสเท่านั้น ไม่ให้สิทธิ์ใด */
export const rememberBrowser = (reply: FastifyReply, keyed: Keyed, phone: string) =>
  setCookie(reply, 'known', knownBrowser(keyed, phone), KNOWN_BROWSER_SECONDS);

type NewSession = {
  accountId: string;
  method: 'otp' | 'pin';
  device: { shopId: string; deviceId: string } | null;
};

export async function startSession(tx: ShopTransaction, { accountId, method, device }: NewSession) {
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
  const { database, auth, keyed } = deps;

  app.post('/v1/auth/otp', { config: { access: 'public' } }, async (request) => {
    const { phone } = parse(otpRequestSchema, request.body);
    return { challengeId: await sendOtp(deps, request, phone, { purpose: 'sign_in' }) };
  });

  app.post('/v1/auth/otp/verify', { config: { access: 'public' } }, (request, reply) =>
    verifyOtp(request, reply, false),
  );

  /** ใช้รหัสเข้าใช้ของเบอร์เดิม แล้วเข้าร้านต่อทันที */
  app.post('/v1/auth/phone-restore', { config: { access: 'public' } }, (request, reply) =>
    verifyOtp(request, reply, true),
  );

  async function verifyOtp(
    request: FastifyRequest,
    reply: FastifyReply,
    restores: boolean,
  ): Promise<SignInResult> {
    const { challengeId: id, code } = parse(otpVerifySchema, request.body);
    const { device } = request.identity;
    const boundDevice = device?.status === 'active' ? device : null;

    // คืนผลแทนการ throw เพราะจำนวนครั้งที่ผิดต้องถูกบันทึก
    const outcome = await auth.withAuth(async (tx) => {
      const checked = await checkOtp(tx, keyed, request, { id, code }, { purpose: 'sign_in' });
      if (typeof checked === 'string') return checked;
      const { phone } = checked;
      const change = await lockPhoneChange(tx, phone);
      if (change) {
        const { rowCount } = await tx.query(
          'SELECT 1 FROM auth.memberships WHERE account_id = $1 AND ($2::uuid IS NULL OR shop_id = $2)',
          [change.accountId, boundDevice?.shopId ?? null],
        );
        if (!rowCount) return 'other_shop';
        // ยังไม่ใช้รหัสทิ้ง เจ้าของจึงกดเอาเบอร์กลับต่อได้ด้วยรหัสเดิม
        if (!restores) return { change };
        await restorePhone(tx, deps, change, boundDevice?.deviceId);
      } else if (restores) return 'not_restorable';
      await useOtp(tx, id);

      if (!boundDevice) {
        // เบอร์ใหม่ได้บัญชีใหม่ เบอร์เดิมได้บัญชีเดิม
        await tx.query(
          `INSERT INTO auth.accounts (id, phone_e164) VALUES (uuidv7(), $1)
           ON CONFLICT (phone_e164) DO NOTHING`,
          [phone],
        );
      }
      // ล็อกบัญชีจน session เสร็จ ถ้าเจ้าของเดิมเอาเบอร์กลับพร้อมกัน session นี้จึงจบไปด้วยหรือไม่เกิดขึ้น
      const account = (
        await tx.query<{ id: string; disabled: boolean; member: boolean }>(
          `SELECT id, disabled_at IS NOT NULL AS disabled,
                  EXISTS (SELECT 1 FROM auth.memberships m
                          WHERE m.account_id = a.id AND m.shop_id = $2) AS member
           FROM auth.accounts a WHERE phone_e164 = $1 FOR SHARE`,
          [phone, boundDevice?.shopId ?? null],
        )
      ).rows[0];
      if (boundDevice && !account?.member) return 'other_shop';
      if (!account) return 'expired';
      if (account.disabled) return 'disabled';
      await endSession(tx, request);
      const session = { accountId: account.id, method: 'otp', device: boundDevice } as const;
      return { ...(await startSession(tx, session)), phone };
    });

    if (typeof outcome === 'object') {
      if ('change' in outcome) {
        const { changedAt, restorableUntil, newPhone } = outcome.change;
        return {
          status: 'phone_changed',
          changedAt: changedAt.toISOString(),
          restorableUntil: restorableUntil.toISOString(),
          newPhoneEnd: phoneEnd(newPhone),
        };
      }
      outcome.setSession(reply);
      // เครื่องขายใช้ร่วมกันหลายคน จึงจำเฉพาะเครื่องส่วนตัว
      if (!boundDevice) rememberBrowser(reply, keyed, outcome.phone);
      return { status: 'ok' };
    }
    if (outcome === 'other_shop') {
      throw new AppError(403, 'other_shop', 'เบอร์นี้ไม่ใช่เจ้าของร้านที่ใช้เครื่องนี้');
    }
    if (outcome === 'disabled') {
      throw new AppError(403, 'account_disabled', 'บัญชีนี้ถูกปิด กรุณาติดต่อผู้ดูแลระบบ');
    }
    if (outcome === 'not_restorable') {
      throw new AppError(409, 'not_restorable', 'เบอร์นี้เอากลับไม่ได้แล้ว กรุณาเข้าใช้ใหม่');
    }
    throw otpError(outcome);
  }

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
