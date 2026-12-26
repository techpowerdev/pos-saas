import { changePhoneSchema, newPhoneCodeSchema, type OwnerPhone, phoneEnd } from '@pos/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { ownerOf } from './identity.ts';
import {
  CURRENT_PHONE_WINDOW,
  checkOtp,
  type OtpFailure,
  otpError,
  sendOtp,
  useOtp,
} from './otp.ts';
import { type ChangeFailure, changePhone, readLatestChange } from './phone-change.ts';
import { recoveringError } from './recovery-store.ts';
import { endOtherSessions, rememberBrowser } from './sign-in.ts';
import { parse } from './validate.ts';

const dayText = new Intl.DateTimeFormat('th-TH', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Bangkok',
});

async function readPhone(tx: ShopTransaction, accountId: string) {
  const { rows } = await tx.query<{ phone: string }>(
    'SELECT phone_e164 AS phone FROM auth.accounts WHERE id = $1 AND disabled_at IS NULL',
    [accountId],
  );
  if (!rows[0]) throw new AppError(401, 'owner_required', 'กรุณาเข้าใช้ใหม่');
  return { phone: rows[0].phone, change: await readLatestChange(tx, accountId) };
}

const describe = ({ phone, change }: Awaited<ReturnType<typeof readPhone>>): OwnerPhone => ({
  phoneEnd: phoneEnd(phone),
  changedAt: change?.changedAt.toISOString() ?? null,
  changeableAt: change?.restorable ? change.restorableUntil.toISOString() : null,
});

function requireChangeable({ change }: Awaited<ReturnType<typeof readPhone>>): void {
  if (!change?.restorable) return;
  const when = dayText.format(change.restorableUntil);
  throw new AppError(409, 'phone_change_wait', `เพิ่งเปลี่ยนเบอร์ไป เปลี่ยนได้อีกครั้งหลัง ${when}`);
}

const changeError = (failure: ChangeFailure) =>
  ({
    expired: otpError('expired'),
    wait: new AppError(409, 'phone_change_wait', 'เพิ่งเปลี่ยนเบอร์ไป ยังเปลี่ยนอีกไม่ได้'),
    recovering: recoveringError(),
    taken: new AppError(409, 'phone_taken', 'เบอร์นี้ใช้กับร้านอื่นอยู่ กรุณาใช้เบอร์อื่น'),
  })[failure];

/** ยืนยันเบอร์ปัจจุบัน ยืนยันเบอร์ใหม่ แล้วเปลี่ยน (spec A6) */
export function registerOwnerPhone(app: FastifyInstance, deps: AccountDeps): void {
  const { auth, keyed, sendSms } = deps;
  // ขั้นแรกคือรหัส SMS ของเบอร์ปัจจุบันอยู่แล้ว เจ้าของที่เข้าด้วย PIN จึงไม่ต้องยืนยันสองรอบ
  const config = { access: 'owner' } as const;
  const phoneOf = (request: FastifyRequest) =>
    auth.withAuth((tx) => readPhone(tx, ownerOf(request).accountId));

  app.get('/v1/owner-phone', { config }, async (request) => describe(await phoneOf(request)));

  app.post('/v1/owner-phone/current-code', { config }, async (request) => {
    const { accountId } = ownerOf(request);
    const current = await phoneOf(request);
    requireChangeable(current);
    const use = { purpose: 'current_phone', accountId } as const;
    return { challengeId: await sendOtp(deps, request, current.phone, use) };
  });

  app.post('/v1/owner-phone/new-code', { config }, async (request) => {
    const { challengeId: id, code, phone: to } = parse(newPhoneCodeSchema, request.body);
    const { accountId } = ownerOf(request);
    const current = await phoneOf(request);
    requireChangeable(current);
    const failure = await auth.withAuth(async (tx): Promise<OtpFailure | null> => {
      const use = { purpose: 'current_phone', accountId } as const;
      const checked = await checkOtp(tx, keyed, request, { id, code }, use);
      if (typeof checked === 'string') return checked;
      if (checked.phone !== current.phone) return 'expired';
      await useOtp(tx, id);
      return null;
    });
    if (failure) throw otpError(failure);
    if (to === current.phone) throw new AppError(400, 'same_phone', 'เบอร์นี้ใช้อยู่แล้ว กรุณาใส่เบอร์ใหม่');
    return {
      challengeId: await sendOtp(deps, request, to, { purpose: 'new_phone', accountId }),
    };
  });

  app.post('/v1/owner-phone/change', { config }, async (request, reply): Promise<OwnerPhone> => {
    const { currentChallengeId, challengeId: id, code } = parse(changePhoneSchema, request.body);
    const { accountId } = ownerOf(request);
    const { device } = request.identity;
    const deviceId = device?.status === 'active' ? device.deviceId : undefined;

    const outcome = await auth.withAuth(async (tx) => {
      const use = { purpose: 'new_phone', accountId } as const;
      const checked = await checkOtp(tx, keyed, request, { id, code }, use);
      if (typeof checked === 'string') return { otp: checked };
      const { rows } = await tx.query<{ phone: string }>(
        `SELECT phone_e164 AS phone FROM auth.otp_challenges
         WHERE id = $1 AND account_id = $2 AND purpose = 'current_phone'
           AND used_at > now() - $3::interval`,
        [currentChallengeId, accountId, CURRENT_PHONE_WINDOW],
      );
      if (!rows[0]) return { otp: 'expired' as const };
      await useOtp(tx, id);
      const from = rows[0].phone;
      const to = checked.phone;
      const input = { accountId, currentChallengeId, from, to, deviceId };
      const failure = await changePhone(tx, deps, input, () =>
        endOtherSessions(tx, request, accountId),
      );
      return failure ? { failure } : { from, to };
    });
    if ('otp' in outcome) throw otpError(outcome.otp ?? 'expired');
    if ('failure' in outcome) throw changeError(outcome.failure ?? 'expired');

    if (!deviceId) rememberBrowser(reply, keyed, outcome.to);
    const text = `เบอร์เข้าร้าน POS ถูกเปลี่ยนเป็นเบอร์ลงท้าย ${phoneEnd(outcome.to)} ถ้าไม่ได้เปลี่ยนเอง ให้เข้าใช้ POS ด้วยเบอร์นี้ภายใน 7 วันเพื่อเอาเบอร์กลับ`;
    // เบอร์เปลี่ยนไปแล้ว ส่งไม่สำเร็จก็ไม่ย้อน เบอร์เดิมยังเอากลับได้เมื่อเข้าใช้
    await sendSms(outcome.from, text).catch((error: unknown) => {
      const reason = error instanceof Error ? error.name : 'unknown';
      request.log.error({ reason }, 'phone change notice failed');
    });
    return describe(await phoneOf(request));
  });
}
