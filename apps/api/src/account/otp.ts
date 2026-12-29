import type { FastifyRequest } from 'fastify';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { clientNetwork } from './client-network.ts';
import { readCookie } from './cookies.ts';
import { isRecentDevice } from './identity.ts';
import { findByOldPhone } from './phone-change.ts';
import { clear, count, deleteExpired, hit, isFull, type Limit } from './rate-limit.ts';
import { type Keyed, randomDigits, sameBytes } from './secrets.ts';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** รหัสใช้ได้เฉพาะเรื่องที่ขอ รหัสเปลี่ยนเบอร์จึงใช้เข้าร้านไม่ได้ และกลับกัน */
export type OtpPurpose =
  | { purpose: 'sign_in' }
  | {
      purpose: 'current_phone' | 'new_phone' | 'recovery_phone' | 'operator_approval';
      accountId: string;
    };

const OTP_TEXTS = {
  sign_in: (code: string) => `รหัสเข้าใช้ POS คือ ${code} ใช้ได้ 5 นาที ห้ามบอกใคร`,
  current_phone: (code: string) =>
    `รหัสเปลี่ยนเบอร์เจ้าของร้าน POS คือ ${code} ใช้ได้ 5 นาที ถ้าไม่ได้ขอเปลี่ยนเบอร์ ห้ามบอกรหัสนี้กับใคร`,
  new_phone: (code: string) =>
    `รหัสยืนยันเบอร์ใหม่ของร้าน POS คือ ${code} ใช้ได้ 5 นาที ถ้าไม่ได้ขอเปลี่ยนเบอร์ ห้ามบอกรหัสนี้กับใคร`,
  recovery_phone: (code: string) =>
    `รหัสยืนยันเบอร์ใหม่เพื่อกู้ร้าน POS คือ ${code} ใช้ได้ 5 นาที ถ้าไม่ได้ขอกู้ร้าน ห้ามบอกรหัสนี้กับใคร`,
  operator_approval: (code: string) =>
    `รหัสอนุมัติการกู้ร้าน POS คือ ${code} ใช้ได้ 5 นาที ถ้าไม่ได้กำลังอนุมัติ ห้ามบอกรหัสนี้กับใคร`,
};

export const knownBrowser = (keyed: Keyed, phone: string) =>
  keyed('known-browser', phone).toString('base64url');

/**
 * โควตารหัส SMS ของเบอร์หนึ่งแยกเป็นกอง คนนอกหรือคนขายที่รู้เบอร์จึงใช้โควตาบนมือถือของเจ้าของหมดไม่ได้
 * known คือเบราว์เซอร์ที่เคยยืนยันเบอร์นี้ ส่วนเครื่องขายของร้านที่เบอร์นี้เป็นเจ้าของมีกองของตัวเอง
 * เบอร์เดิมที่ยังเอากลับได้นับเป็นเบอร์ของร้านด้วย และแยกกองคนนอกตามเครือข่าย
 * เพราะเจ้าของอาจเหลือแค่มือถือเครื่องใหม่ กองที่แยกแล้วจึงมีเพดานรวมต่อเบอร์ (`shared`)
 */
async function quotaOf(
  tx: ShopTransaction,
  keyed: Keyed,
  request: FastifyRequest,
  phone: string,
  { purpose }: OtpPurpose,
): Promise<{ quota: string; shared: boolean }> {
  const { device } = request.identity;
  // แยกจากการเข้าใช้ เพราะต้องขอได้แม้โควตาของเรื่องอื่นหมด
  if (purpose === 'operator_approval') return { quota: 'operator', shared: false };
  if (purpose === 'recovery_phone') {
    return { quota: `recovery:${device?.deviceId}`, shared: false };
  }
  const restorable = await findByOldPhone(tx, phone);
  const stranger = restorable
    ? { quota: `stranger:${clientNetwork(request.clientIp)}`, shared: true }
    : { quota: 'stranger', shared: false };
  // ดูเครื่องขายก่อนคุกกี้ เพราะมือถือเจ้าของที่กลายเป็นเครื่องขายยังมีคุกกี้ แต่คนขายใช้ร่วมแล้ว
  // เครื่องที่เพิ่งถูกถอดยังแยกกองในช่วงเอาคืน ใช้แยกโควตาเท่านั้น ไม่ให้สิทธิ์ใด
  if (!device || !(device.status === 'active' || (restorable && isRecentDevice(device)))) {
    const cookie = readCookie(request, 'known') ?? '';
    const known = sameBytes(Buffer.from(cookie), Buffer.from(knownBrowser(keyed, phone)));
    return known ? { quota: 'known', shared: false } : stranger;
  }
  const { rowCount } = await tx.query(
    `SELECT 1 FROM auth.memberships m JOIN auth.accounts a ON a.id = m.account_id
     WHERE (a.phone_e164 = $1 OR a.id = $3) AND m.shop_id = $2`,
    [phone, device.shopId, restorable?.accountId ?? null],
  );
  return rowCount ? { quota: `device:${device.deviceId}`, shared: false } : stranger;
}

/** เพดานรวมของกองที่แยกตามเครือข่าย คิดเป็นกี่เท่าของกองเดียว */
const SHARED_FACTOR = 5;

const accountOf = (use: OtpPurpose) => (use.purpose === 'sign_in' ? null : use.accountId);

/** ส่งรหัสไปที่เบอร์แล้วคืนเลขอ้างอิง */
export async function sendOtp(
  { auth, keyed, sendSms, otpDailyLimit, trialPhones }: AccountDeps,
  request: FastifyRequest,
  phone: string,
  use: OtpPurpose,
): Promise<string> {
  const code = randomDigits(6);
  await auth.withAuth(deleteExpired);
  const outcome = await auth.withAuth(async (tx) => {
    // เพดานทั้งระบบอยู่ท้ายสุด คำขอที่ติดเพดานอื่นจึงไม่กินโควตาของทุกคน
    // และ IP อยู่แรกสุด IP ที่ติดเพดานแล้วจึงใช้โควตาของเบอร์คนอื่นไม่ได้
    const { quota, shared } = await quotaOf(tx, keyed, request, phone, use);
    const cooldown = keyed('otp-cooldown', quota, phone);
    const network = keyed('otp-ip', clientNetwork(request.clientIp));
    if (!(await hit(tx, { bucket: network, max: 30, seconds: HOUR })))
      return { blocked: 'limit' } as const;
    // หลังนับ IP คนนอกจึงไล่หาเบอร์ในรายชื่อไม่ได้
    if (trialPhones && !trialPhones.includes(phone)) return { blocked: 'not_invited' } as const;
    if (!(await hit(tx, { bucket: cooldown, max: 1, seconds: MINUTE })))
      return { blocked: 'cooldown' } as const;
    // บัญชีหนึ่งส่งหาเบอร์อื่นได้จำกัด ไม่ให้ใช้เป็นเครื่องส่ง SMS หาคนอื่น
    // นับหลังช่วงรอ การกดซ้ำที่ไม่ได้ส่ง SMS จึงไม่กินโควตาของวัน
    if (use.purpose === 'new_phone') {
      const newPhones = { bucket: keyed('otp-new-phone', use.accountId), max: 5, seconds: DAY };
      if (!(await hit(tx, newPhones))) return { blocked: 'limit' } as const;
    }
    if (use.purpose === 'recovery_phone') {
      const newPhones = { bucket: keyed('otp-recovery', quota), max: 5, seconds: DAY };
      if (!(await hit(tx, newPhones))) return { blocked: 'limit' } as const;
    }
    const perPhone: Limit[] = [
      { bucket: keyed('otp-hour', quota, phone), max: 5, seconds: HOUR },
      { bucket: keyed('otp-day', quota, phone), max: 10, seconds: DAY },
    ];
    if (shared) {
      const bucket = keyed('otp-day-shared', phone);
      perPhone.push({ bucket, max: 10 * SHARED_FACTOR, seconds: DAY });
    }
    for (const limit of perPhone) {
      if (!(await hit(tx, limit))) return { blocked: 'limit' } as const;
    }
    const total = { bucket: keyed('otp-total'), max: otpDailyLimit, seconds: DAY };
    if (!(await hit(tx, total))) return { blocked: 'total' } as const;

    const { rows } = await tx.query<{ id: string }>('SELECT uuidv7() AS id');
    const id = rows[0]?.id ?? '';
    await tx.query(
      `INSERT INTO auth.otp_challenges (id, phone_e164, code_hash, expires_at, purpose, account_id)
       VALUES ($1, $2, $3, now() + interval '5 minutes', $4, $5)`,
      [id, phone, keyed('otp', id, code).toString('hex'), use.purpose, accountOf(use)],
    );
    return { id, cooldown };
  });

  if ('blocked' in outcome) {
    if (outcome.blocked === 'cooldown') {
      throw new AppError(429, 'otp_cooldown', 'เพิ่งส่งรหัสไป กรุณารอ 1 นาทีแล้วขอใหม่');
    }
    if (outcome.blocked === 'not_invited') {
      throw new AppError(403, 'phone_not_invited', 'เบอร์นี้ยังไม่ได้รับเชิญให้ทดลองใช้');
    }
    if (outcome.blocked === 'total') request.log.error('daily otp limit reached');
    throw new AppError(429, 'otp_limit', 'ขอรหัสบ่อยเกินไป กรุณาลองใหม่ภายหลัง');
  }
  try {
    await sendSms(phone, OTP_TEXTS[use.purpose](code));
  } catch (error) {
    // ข้อความของผู้ให้บริการอาจมีเบอร์โทร จึงเก็บแค่ชนิด
    request.log.error({ reason: error instanceof Error ? error.name : 'unknown' }, 'sms failed');
    // ผู้ใช้ไม่ได้รหัส จึงไม่ต้องรอครบนาที แต่ยังนับในเพดานรายชั่วโมง
    await auth.withAuth((tx) => clear(tx, [outcome.cooldown]));
    throw new AppError(502, 'sms_failed', 'ส่ง SMS ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');
  }
  return outcome.id;
}

export type OtpFailure = 'expired' | 'wrong' | 'limit';
export const otpError = (failure: OtpFailure): AppError =>
  ({
    expired: new AppError(400, 'otp_expired', 'รหัสนี้ใช้ไม่ได้แล้ว กรุณาขอรหัสใหม่'),
    wrong: new AppError(400, 'otp_wrong', 'รหัสไม่ถูกต้อง กรุณาดู SMS ล่าสุดแล้วลองใหม่'),
    limit: new AppError(429, 'otp_limit', 'ใส่รหัสผิดหลายครั้งเกินไป กรุณาลองใหม่พรุ่งนี้'),
  })[failure];

/** ยืนยันเบอร์ปัจจุบันแล้วต้องเปลี่ยนให้เสร็จในเวลานี้ */
export const CURRENT_PHONE_WINDOW = '10 minutes';

/**
 * ตรวจรหัสและล็อกไว้จนจบ transaction คืนเบอร์ถ้าถูก ผู้เรียกต้องเรียก `useOtp` เมื่อรหัสถูกใช้แล้ว
 * และต้องคืนผลออกจาก transaction แทนการ throw เพราะจำนวนครั้งที่ผิดต้องถูกบันทึก
 * รหัสของเบอร์ปัจจุบันใช้ซ้ำได้ช่วงสั้น ๆ เพราะการส่งรหัสไปเบอร์ใหม่อาจไม่สำเร็จ
 */
export async function checkOtp(
  tx: ShopTransaction,
  keyed: Keyed,
  request: FastifyRequest,
  { id, code }: { id: string; code: string },
  use: OtpPurpose,
): Promise<{ phone: string } | OtpFailure> {
  const { rows } = await tx.query<{ phone_e164: string; code_hash: string; usable: boolean }>(
    `SELECT phone_e164, code_hash,
            attempts < 5 AND CASE WHEN used_at IS NULL THEN expires_at > now()
              ELSE purpose = 'current_phone' AND used_at > now() - $4::interval END AS usable
     FROM auth.otp_challenges
     WHERE id = $1 AND purpose = $2 AND account_id IS NOT DISTINCT FROM $3 FOR UPDATE`,
    [id, use.purpose, accountOf(use), CURRENT_PHONE_WINDOW],
  );
  const challenge = rows[0];
  if (!challenge?.usable) return 'expired';
  const phone = challenge.phone_e164;
  const { quota, shared } = await quotaOf(tx, keyed, request, phone, use);
  const wrongs: Limit[] = [{ bucket: keyed('otp-wrong', quota, phone), max: 20, seconds: DAY }];
  if (shared) {
    const bucket = keyed('otp-wrong-shared', phone);
    wrongs.push({ bucket, max: 20 * SHARED_FACTOR, seconds: DAY });
  }
  for (const wrong of wrongs) if (await isFull(tx, wrong)) return 'limit';
  if (!sameBytes(Buffer.from(challenge.code_hash, 'hex'), keyed('otp', id, code))) {
    for (const { bucket, seconds } of wrongs) await count(tx, bucket, seconds);
    await tx.query('UPDATE auth.otp_challenges SET attempts = attempts + 1 WHERE id = $1', [id]);
    return 'wrong';
  }
  return { phone };
}

/** เวลาที่ใช้ครั้งแรกไม่เลื่อน การส่งซ้ำจึงไม่ต่ออายุ */
export const useOtp = (tx: ShopTransaction, id: string) =>
  tx.query('UPDATE auth.otp_challenges SET used_at = coalesce(used_at, now()) WHERE id = $1', [id]);
