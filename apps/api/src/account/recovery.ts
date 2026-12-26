import {
  completeRecoverySchema,
  hashPin,
  openRecoverySchema,
  phoneEnd,
  type RecoveryStatus,
  recoveryPhoneSchema,
} from '@pos/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { anyDeviceOf, type DeviceIdentity, isRecentDevice, ownerOf } from './identity.ts';
import { checkOtp, otpError, sendOtp, useOtp } from './otp.ts';
import {
  auditOwner,
  findByOldPhone,
  lockPhoneHolder,
  lockPhones,
  releasePhone,
} from './phone-change.ts';
import { hit } from './rate-limit.ts';
import {
  ACTIVE,
  lockRecovery,
  notify,
  type Recovery,
  readAccountPhone,
  readRecoveries,
  readRivals,
  recoveryClosed,
  recoveryCode,
} from './recovery-store.ts';
import { clearPinAttempts, endSession, rememberBrowser, startSession } from './sign-in.ts';
import { parse } from './validate.ts';

const DAY = 24 * 60 * 60;

const idParams = z.object({ id: z.guid() });
const taken = () => new AppError(409, 'phone_taken', 'เบอร์นี้ใช้กับร้านอื่นอยู่ กรุณาใช้เบอร์อื่น');

/** เครื่องที่ใช้เปิดคำขอได้ คือที่จับคู่อยู่ หรือเพิ่งถูกถอด */
function recoveryDevice(request: FastifyRequest): DeviceIdentity {
  const device = anyDeviceOf(request);
  if (!isRecentDevice(device)) {
    throw new AppError(
      403,
      'device_too_old',
      'เครื่องนี้ถูกถอดจากร้านนานแล้ว กรุณาเข้าใช้ด้วยเบอร์ใหม่บนมือถือแล้วขอกู้ร้านจากที่นั่น',
    );
  }
  return device;
}

async function accountOfShop(tx: ShopTransaction, shopId: string): Promise<string> {
  const { rows } = await tx.query<{ account_id: string }>(
    'SELECT account_id FROM auth.memberships WHERE shop_id = $1 LIMIT 1',
    [shopId],
  );
  if (!rows[0]) throw new AppError(404, 'shop_not_found', 'ไม่พบร้านนี้');
  return rows[0].account_id;
}

type Opened = { recovery: Recovery; currentPhone: string | null; notifyOperators: boolean };

/** ผู้เรียกยืนยันเบอร์ใหม่และล็อกเบอร์แล้ว */
async function openRecovery(
  tx: ShopTransaction,
  { keyed }: AccountDeps,
  target: { phone: string; device: DeviceIdentity | null; accountId: string | null },
): Promise<Opened> {
  const { phone, device, accountId } = target;
  const deviceId = device?.deviceId ?? null;
  // เครื่องเดียวส่งพร้อมกันจากหลายเบอร์ต้องนับทีละคำขอ
  if (deviceId) {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `recovery:${deviceId}`,
    ]);
  }
  const { rows } = await tx.query<{ active: boolean }>(
    `SELECT ${ACTIVE} AS active FROM auth.owner_recoveries
     WHERE (device_id = $1 OR new_phone_e164 = $2) AND opened_at > now() - interval '60 days'`,
    [deviceId, phone],
  );
  if (rows.some(({ active }) => active)) {
    throw new AppError(409, 'recovery_open', 'มีคำขอกู้ร้านที่ยังไม่จบอยู่แล้ว');
  }
  const { rowCount } = await tx.query(
    `SELECT 1 FROM auth.owner_recoveries WHERE opened_at > now() - interval '30 days'
       AND CASE WHEN $1::uuid IS NULL THEN device_id IS NULL AND new_phone_e164 = $2
                ELSE device_id = $1 END`,
    [deviceId, phone],
  );
  if ((rowCount ?? 0) >= 3) {
    throw new AppError(429, 'recovery_limit', 'ขอกู้ร้านบ่อยเกินไป กรุณาลองใหม่ภายหลัง');
  }
  const { rows: added } = await tx.query<{ id: string }>(
    `INSERT INTO auth.owner_recoveries (id, account_id, shop_id, device_id, new_phone_e164)
     VALUES (uuidv7(), $1, $2, $3, $4) RETURNING id`,
    [accountId, device?.shopId ?? null, deviceId, phone],
  );
  const [recovery] = await readRecoveries(tx, 'id = $1', [added[0]?.id]);
  if (!recovery) throw new Error('บันทึกคำขอกู้ร้านไม่สำเร็จ');
  return {
    recovery,
    currentPhone: accountId && (await phoneToWarn(tx, keyed, accountId)),
    notifyOperators: await hit(tx, {
      bucket: keyed('recovery-operators'),
      max: 20,
      seconds: DAY,
    }),
  };
}

/** บอกเบอร์ปัจจุบันเรื่องคำขอใหม่ไม่เกินวันละครั้ง `null` คือบอกไปแล้ววันนี้ */
export async function phoneToWarn(
  tx: ShopTransaction,
  keyed: AccountDeps['keyed'],
  accountId: string,
): Promise<string | null> {
  const limit = { bucket: keyed('recovery-notice', accountId), max: 1, seconds: DAY };
  return (await hit(tx, limit)) ? readAccountPhone(tx, accountId) : null;
}

export const openedText = (newPhone: string) =>
  `มีคนขอย้ายร้าน POS ของคุณไปเบอร์ลงท้าย ${phoneEnd(newPhone)} ถ้าไม่ใช่คุณ ให้เข้าใช้ POS ด้วยเบอร์นี้แล้วคัดค้าน`;

/** เบอร์ที่ยืนยันแล้วของคนที่เข้าใช้บนเครื่องส่วนตัวและยังไม่มีร้าน */
async function claimantPhone(tx: ShopTransaction, request: FastifyRequest) {
  const { owner, device } = request.identity;
  if (!owner || owner.shop || owner.method !== 'otp' || device?.status === 'active') return null;
  return readAccountPhone(tx, owner.accountId);
}

/** คำขอล่าสุดของเครื่องนี้หรือของเบอร์ที่ยืนยันแล้ว */
async function findMine(tx: ShopTransaction, request: FastifyRequest, phone: string | null) {
  const deviceId = request.identity.device?.deviceId ?? null;
  if (!phone && !deviceId) return null;
  const [recovery] = await readRecoveries(
    tx,
    `(device_id = $1 OR new_phone_e164 = $2)
     AND (${ACTIVE} OR (outcome = 'rejected' AND closed_at > now() - interval '7 days'))
     ORDER BY closed_at IS NULL DESC, new_phone_e164 IS NOT DISTINCT FROM $2 DESC, opened_at DESC
     LIMIT 1`,
    [deviceId, phone],
  );
  if (!recovery) return null;
  const isClaimant = recovery.newPhone === phone;
  // เลขนี้พิสูจน์ว่าผู้ขออยู่กับเครื่อง คนที่มีแค่เบอร์ใหม่จึงไม่เห็น
  const showsCode = recovery.deviceId ? recovery.deviceId === deviceId : isClaimant;
  return { recovery, isClaimant, showsCode };
}

const describe = ({ id, newPhone, openedAt, status, effectiveAt }: Recovery) => ({
  id,
  newPhoneEnd: phoneEnd(newPhone),
  openedAt: openedAt.toISOString(),
  status,
  effectiveAt: effectiveAt?.toISOString() ?? null,
});

/** เจ้าของที่รับ SMS ที่เบอร์เดิมไม่ได้แล้วขอร้านคืนผ่านทีมงาน (spec A7) */
export function registerRecoveries(app: FastifyInstance, deps: AccountDeps): void {
  const { auth, keyed, operatorPhones } = deps;

  async function announce(request: FastifyRequest, opened: Opened): Promise<RecoveryStatus> {
    const { recovery, currentPhone, notifyOperators } = opened;
    if (currentPhone) await notify(deps, request, [currentPhone], openedText(recovery.newPhone));
    if (notifyOperators) {
      await notify(deps, request, operatorPhones, 'มีคำขอกู้ร้าน POS ใหม่ เปิดหน้าทีมงานเพื่อตรวจ');
    }
    return readStatus(request);
  }

  const readStatus = (request: FastifyRequest) =>
    auth.withAuth(async (tx): Promise<RecoveryStatus> => {
      const mine = await findMine(tx, request, await claimantPhone(tx, request));
      const { device, owner } = request.identity;
      const shopId = device?.status === 'active' ? device.shopId : owner?.shop?.shopId;
      const notices = shopId
        ? await readRecoveries(
            tx,
            `account_id IN (SELECT account_id FROM auth.memberships WHERE shop_id = $1)
             AND ${ACTIVE} ORDER BY opened_at`,
            [shopId],
          )
        : [];
      const isRejected = mine?.recovery.isRejected;
      return {
        mine: mine && {
          ...describe(mine.recovery),
          ...(isRejected && { status: 'rejected' as const }),
          code: mine.showsCode && !isRejected ? recoveryCode(keyed, mine.recovery.id) : null,
          canComplete: mine.isClaimant && !isRejected && mine.recovery.status === 'ready',
          expiresAt: mine.recovery.expiresAt.toISOString(),
        },
        notices: notices.map((recovery) => ({
          ...describe(recovery),
          canObject: recovery.objectedAt === null,
        })),
      };
    });

  app.get('/v1/recoveries/current', { config: { access: 'public' } }, readStatus);

  app.post('/v1/recoveries/code', { config: { access: 'device-any' } }, async (request) => {
    const { phone } = parse(recoveryPhoneSchema, request.body);
    const { shopId } = recoveryDevice(request);
    const accountId = await auth.withAuth((tx) => accountOfShop(tx, shopId));
    const use = { purpose: 'recovery_phone', accountId } as const;
    return { challengeId: await sendOtp(deps, request, phone, use) };
  });

  app.post('/v1/recoveries', { config: { access: 'device-any' } }, async (request, reply) => {
    const input = parse(openRecoverySchema, request.body);
    const { challengeId: id, code } = input;
    const device = recoveryDevice(request);
    const outcome = await auth.withAuth(async (tx) => {
      const accountId = await accountOfShop(tx, device.shopId);
      const use = { purpose: 'recovery_phone', accountId } as const;
      const checked = await checkOtp(tx, keyed, request, { id, code }, use);
      if (typeof checked === 'string') return checked;
      const { phone } = checked;
      await lockPhones(tx, phone);
      if ((await readAccountPhone(tx, accountId)) === phone) {
        throw new AppError(409, 'same_phone', 'เบอร์นี้เป็นเบอร์ของร้านอยู่แล้ว ใช้เข้าร้านได้เลย');
      }
      if ((await findByOldPhone(tx, phone))?.accountId === accountId) {
        throw new AppError(
          409,
          'phone_restorable',
          'เบอร์นี้เอาร้านกลับได้เลย ให้เข้าใช้ด้วยเบอร์นี้แล้วแตะ “เอาเบอร์นี้กลับมา”',
        );
      }
      if ((await lockPhoneHolder(tx, phone)) === 'shop') throw taken();
      const opened = await openRecovery(tx, deps, { phone, device, accountId });
      await useOtp(tx, id);
      await auditOwner(tx, deps, accountId, {
        action: 'owner.open_recovery',
        after: { phone_end: phoneEnd(phone) },
        deviceId: device.deviceId,
        isOwner: false,
      });
      return opened;
    });
    if (typeof outcome === 'string') throw otpError(outcome);
    return reply.status(201).send(await announce(request, outcome));
  });

  // เครื่องหายด้วย ทีมงานเป็นคนผูกคำขอกับร้าน จึงยังไม่บอกว่าเป็นร้านไหน
  app.post(
    '/v1/recoveries/without-device',
    { config: { access: 'account' } },
    async (request, reply) => {
      const opened = await auth.withAuth(async (tx) => {
        const phone = await claimantPhone(tx, request);
        if (!phone) throw taken();
        await lockPhones(tx, phone);
        if ((await lockPhoneHolder(tx, phone)) === 'shop') throw taken();
        return openRecovery(tx, deps, { phone, device: null, accountId: null });
      });
      return reply.status(201).send(await announce(request, opened));
    },
  );

  app.post('/v1/recoveries/cancel', { config: { access: 'public' } }, async (request) => {
    await auth.withAuth(async (tx) => {
      const mine = await findMine(tx, request, await claimantPhone(tx, request));
      const recovery = mine && (await lockRecovery(tx, mine.recovery.id));
      if (!recovery) return;
      // เครื่องขายใช้ร่วมกันหลายคน คนขายจึงล้มคำขอที่ตรวจผ่านแล้วไม่ได้
      if (recovery.approvedAt && !mine.isClaimant) {
        throw new AppError(403, 'new_phone_required', 'คำขอนี้อนุมัติแล้ว ให้เข้าใช้ด้วยเบอร์ใหม่ก่อนยกเลิก');
      }
      await tx.query(
        `UPDATE auth.owner_recoveries SET closed_at = now(), outcome = 'cancelled' WHERE id = $1`,
        [recovery.id],
      );
      if (!recovery.accountId) return;
      await auditOwner(tx, deps, recovery.accountId, {
        action: 'owner.cancel_recovery',
        after: { phone_end: phoneEnd(recovery.newPhone) },
        deviceId: recovery.deviceId ?? undefined,
        isOwner: false,
      });
    });
    return readStatus(request);
  });

  app.post('/v1/recoveries/:id/object', { config: { access: 'owner-otp' } }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { accountId } = ownerOf(request);
    const objected = await auth.withAuth(async (tx) => {
      const recovery = await lockRecovery(tx, id);
      if (recovery?.accountId !== accountId) throw recoveryClosed();
      // กดซ้ำได้ผลเดิม และทีมงานตัดสินไปแล้วคัดค้านซ้ำไม่ได้
      if (recovery.objectedAt) return false;
      await tx.query('UPDATE auth.owner_recoveries SET objected_at = now() WHERE id = $1', [id]);
      await auditOwner(tx, deps, accountId, {
        action: 'owner.object_recovery',
        after: { phone_end: phoneEnd(recovery.newPhone) },
        deviceId: request.identity.device?.deviceId,
        isOwner: true,
      });
      return true;
    });
    if (objected) {
      await notify(deps, request, operatorPhones, 'มีคนคัดค้านคำขอกู้ร้าน POS เปิดหน้าทีมงานเพื่อตรวจ');
    }
    return readStatus(request);
  });

  app.post('/v1/recoveries/complete', { config: { access: 'public' } }, async (request, reply) => {
    const { pin, proof } = parse(completeRecoverySchema, request.body);
    const { device } = request.identity;
    const boundDevice = device?.status === 'active' ? device : null;
    const notReady = new AppError(409, 'recovery_not_ready', 'ยังรับร้านคืนไม่ได้ กรุณาเปิดหน้านี้ใหม่');

    /** คำขอที่พร้อมให้ผู้ส่งรับร้าน อ่านโดยยังไม่ล็อกบัญชี */
    const findReady = async (tx: ShopTransaction) => {
      let phone = await claimantPhone(tx, request);
      let shopAccountId: string | null = null;
      if (boundDevice && proof) {
        const { challengeId, code } = proof;
        shopAccountId = await accountOfShop(tx, boundDevice.shopId);
        const use = { purpose: 'recovery_phone', accountId: shopAccountId } as const;
        const checked = await checkOtp(tx, keyed, request, { id: challengeId, code }, use);
        if (typeof checked === 'string') return checked;
        phone = checked.phone;
      }
      const mine = phone ? await findMine(tx, request, phone) : null;
      const accountId = mine?.recovery.accountId;
      if (!mine?.isClaimant || !accountId || mine.recovery.status !== 'ready') throw notReady;
      // เบอร์เดียวมีคำขอของร้านเดียว บนเครื่องขายจึงต้องเป็นร้านของเครื่องนั้น
      if (shopAccountId && shopAccountId !== accountId) throw notReady;
      return { accountId, recovery: mine.recovery };
    };

    // hash หนักและไม่ควรทำระหว่างถือล็อก จึงตรวจก่อนว่าผู้ส่งรับร้านได้ แล้วตรวจซ้ำตอนบันทึก
    const early = await auth.withAuth(findReady);
    if (typeof early === 'string') throw otpError(early);
    const pinHash = await hashPin(pin);
    const outcome = await auth.withAuth(async (tx) => {
      const ready = await findReady(tx);
      if (typeof ready === 'string') return ready;
      const { accountId } = ready;
      const { id, newPhone: to } = ready.recovery;
      const from = await readAccountPhone(tx, accountId);
      await lockPhones(tx, from, to);
      const recovery = await lockRecovery(tx, id);
      if (recovery?.status !== 'ready') throw notReady;
      // เบอร์ปัจจุบันเพิ่งเปลี่ยนระหว่างรอล็อก ต้องล็อกเบอร์ที่ถูกก่อน
      if ((await readAccountPhone(tx, accountId)) !== from) {
        throw new AppError(503, 'try_again', 'ระบบกำลังทำรายการอื่นอยู่ กรุณาลองใหม่อีกครั้ง');
      }
      // คำขอที่ชื่อบันทึกไว้ก่อนอาจเป็นของเจ้าของตัวจริง ทีมงานต้องอนุมัติหรือปฏิเสธคำขอนั้นก่อน
      if ((await readRivals(tx, recovery)).some(({ isEarlier }) => isEarlier)) {
        throw new AppError(
          409,
          'recovery_contested',
          'มีคำขออื่นของร้านนี้ที่ทีมงานกำลังตรวจ กรุณารอทีมงานติดต่อ',
        );
      }
      if (!(await releasePhone(tx, to))) throw taken();
      if (boundDevice && proof) await useOtp(tx, proof.challengeId);
      await tx.query('UPDATE auth.accounts SET phone_e164 = $2 WHERE id = $1', [accountId, to]);
      await tx.query(
        `UPDATE auth.phone_changes SET closed_at = clock_timestamp()
         WHERE account_id = $1 AND restored_at IS NULL AND closed_at IS NULL`,
        [accountId],
      );
      await tx.query(
        `UPDATE auth.owner_recoveries SET closed_at = clock_timestamp(),
           outcome = CASE WHEN id = $2 THEN 'completed' ELSE 'replaced' END
         WHERE account_id = $1 AND closed_at IS NULL`,
        [accountId, id],
      );
      // ชื่อที่ใส่ทีหลังใช้ขอร้านคืนไม่ได้อีก ชื่อที่บันทึกก่อนยังใช้ได้ เผื่อกู้ร้านให้ผิดคน
      await tx.query(
        `UPDATE auth.id_card_names SET retired_at = now()
         WHERE account_id = $1 AND retired_at IS NULL
           AND recorded_at > (SELECT recorded_at FROM auth.id_card_names WHERE id = $2)`,
        [accountId, recovery.nameId],
      );
      await tx.query(
        'UPDATE auth.sessions SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL',
        [accountId],
      );
      await endSession(tx, request);
      const session = await startSession(tx, { accountId, method: 'otp', device: boundDevice });
      const { rows: owners } = await tx.query<{ shop_id: string; staff_id: string }>(
        'SELECT shop_id, staff_id FROM auth.memberships WHERE account_id = $1',
        [accountId],
      );
      await auditOwner(
        tx,
        deps,
        accountId,
        {
          action: 'owner.complete_recovery',
          before: { phone_end: phoneEnd(from) },
          after: { phone_end: phoneEnd(to) },
          deviceId: boundDevice?.deviceId,
          isOwner: false,
        },
        // PIN เดิมอาจมีคนอื่นรู้ จึงเปลี่ยนพร้อมกัน
        (shopTx, staffId) =>
          shopTx.query('UPDATE pos.staff SET pin_hash = $2 WHERE id = $1', [staffId, pinHash]),
      );
      return { session, owners, from, to, openedAt: recovery.openedAt };
    });
    if (typeof outcome === 'string') throw otpError(outcome);
    const { session, owners, from, to, openedAt } = outcome;
    // การใส่ PIN ล็อกตัวนับก่อนบัญชี จึงล้างหลังปล่อยล็อกบัญชีแล้ว
    await auth.withAuth(async (tx) => {
      for (const owner of owners) await clearPinAttempts(tx, keyed, owner.shop_id, owner.staff_id);
    });
    session.setSession(reply);
    if (!boundDevice) rememberBrowser(reply, keyed, to);
    await notify(
      deps,
      request,
      [from],
      `ร้าน POS ย้ายไปเบอร์ลงท้าย ${phoneEnd(to)} แล้ว เบอร์นี้เข้าร้านไม่ได้อีก ถ้าไม่ใช่คุณ ให้ติดต่อทีมงานทันที`,
    );
    return { status: 'ok', openedAt: openedAt.toISOString() };
  });
}
