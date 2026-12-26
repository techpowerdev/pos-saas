import {
  checkRecoverySchema,
  linkRecoverySchema,
  type OperatorRecovery,
  type OperatorRecoveryDetail,
  openRecoverySchema,
  phoneEnd,
  rejectRecoverySchema,
  settleObjectionSchema,
} from '@pos/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { operatorOf } from './identity.ts';
import { checkOtp, type OtpFailure, otpError, sendOtp, useOtp } from './otp.ts';
import { auditOwner } from './phone-change.ts';
import { openedText, phoneToWarn } from './recovery.ts';
import {
  ACTIVE,
  lockRecovery,
  MAX_CHECKS,
  matchIdCardName,
  notify,
  type Recovery,
  readAccountPhone,
  readRecoveries,
  readRivals,
  recoveryClosed,
  recoveryCode,
} from './recovery-store.ts';
import { sameBytes } from './secrets.ts';
import { parse } from './validate.ts';

const idParams = z.object({ id: z.guid() });
const MAX_ROWS = 100;
/** ผู้คัดค้านมีเวลาเท่านี้ก่อนถือว่าไม่มาตรวจ */
const ABSENT_MS = 3 * 24 * 60 * 60 * 1000;

const dayText = new Intl.DateTimeFormat('th-TH', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Bangkok',
});

const nameMismatch = () =>
  new AppError(409, 'name_mismatch', 'ชื่อไม่ตรงกับที่ร้านบันทึกไว้ ตรวจตัวสะกดบนบัตรแล้วลองใหม่');

/** ทีมงานตรวจ อนุมัติ และตัดสินคำขอกู้ร้าน (spec A7) */
export function registerOperatorRecoveries(app: FastifyInstance, deps: AccountDeps): void {
  const { auth, billing, database, keyed } = deps;
  const config = { access: 'operator' } as const;

  /** ชื่อร้านอ่านด้วยบทบาทของทีมงาน เหมือนหน้าค่าสมาชิก */
  async function describe(recoveries: Recovery[]): Promise<OperatorRecovery[]> {
    const { rows } = await billing.withBilling((tx) =>
      tx.query<{ id: string; name: string }>(
        'SELECT id, name FROM pos.shops WHERE id = ANY($1::uuid[])',
        [recoveries.flatMap(({ shopId }) => shopId ?? [])],
      ),
    );
    const shops = new Map(rows.map((shop) => [shop.id, shop]));
    return recoveries.map((recovery) => ({
      id: recovery.id,
      shop: (recovery.shopId && shops.get(recovery.shopId)) || null,
      newPhone: recovery.newPhone,
      hasDevice: recovery.deviceId !== null,
      openedAt: recovery.openedAt.toISOString(),
      status: recovery.status,
      effectiveAt: recovery.effectiveAt?.toISOString() ?? null,
      objectedAt: recovery.objectedAt?.toISOString() ?? null,
    }));
  }

  async function readDevice({ shopId, deviceId }: Recovery) {
    if (!shopId || !deviceId) return null;
    const { rows } = await database.withShop(shopId, (tx) =>
      tx.query<{ label: string; enrolled_at: Date; revoked_at: Date | null }>(
        'SELECT label, enrolled_at, revoked_at FROM pos.devices WHERE id = $1',
        [deviceId],
      ),
    );
    const [device] = rows;
    if (!device) return null;
    return {
      label: device.label,
      enrolledAt: device.enrolled_at.toISOString(),
      revokedAt: device.revoked_at?.toISOString() ?? null,
    };
  }

  async function readDetail(id: string): Promise<OperatorRecoveryDetail> {
    const found = await auth.withAuth(async (tx) => {
      const [recovery] = await readRecoveries(tx, `id = $1 AND ${ACTIVE}`, [id]);
      if (!recovery) throw recoveryClosed();
      const { rows: changes } = await tx.query<{ old: string; new: string; at: Date }>(
        `SELECT old_phone_e164 AS old, new_phone_e164 AS new, changed_at AS at
         FROM auth.phone_changes WHERE account_id = $1 ORDER BY changed_at DESC LIMIT 10`,
        [recovery.accountId],
      );
      const isObjected = recovery.status === 'objected' && recovery.accountId;
      const currentPhone = isObjected ? await readAccountPhone(tx, isObjected) : null;
      return { recovery, changes, currentPhone };
    });
    const { recovery, changes, currentPhone } = found;
    const [summary] = await describe([recovery]);
    if (!summary) throw recoveryClosed();
    const { objectedAt } = recovery;
    return {
      ...summary,
      isChecked: recovery.checkedAt !== null,
      attemptsLeft: Math.max(0, MAX_CHECKS - recovery.attempts),
      device: await readDevice(recovery),
      currentPhone,
      absentFrom:
        currentPhone && objectedAt
          ? new Date(objectedAt.getTime() + ABSENT_MS).toISOString()
          : null,
      phoneChanges: changes.map((change) => ({
        oldPhoneEnd: phoneEnd(change.old),
        newPhoneEnd: phoneEnd(change.new),
        changedAt: change.at.toISOString(),
      })),
      linkReason: recovery.linkReason,
      evidence: recovery.evidence ?? [],
    };
  }

  /** ล็อกคำขอที่ผูกกับร้านแล้ว */
  async function lockLinked(tx: ShopTransaction, id: string) {
    const recovery = await lockRecovery(tx, id);
    if (!recovery) throw recoveryClosed();
    const { accountId } = recovery;
    if (!accountId) throw new AppError(409, 'shop_required', 'เลือกร้านของคำขอนี้ก่อน');
    return { ...recovery, accountId };
  }

  const approvalUse = (request: FastifyRequest) => {
    const accountId = request.identity.owner?.accountId;
    if (!accountId) throw new Error('access ต้องกันคำขอนี้แล้ว');
    return { purpose: 'operator_approval', accountId } as const;
  };
  /** ใช้รหัสทิ้งก่อนทำต่อ รหัสหนึ่งจึงอนุมัติได้เรื่องเดียว */
  async function useApproval(
    tx: ShopTransaction,
    request: FastifyRequest,
    { challengeId: id, code }: { challengeId: string; code: string },
  ): Promise<OtpFailure | null> {
    const checked = await checkOtp(tx, keyed, request, { id, code }, approvalUse(request));
    if (typeof checked === 'string') return checked;
    await useOtp(tx, id);
    return null;
  }

  const record = (
    tx: ShopTransaction,
    { accountId, newPhone }: { accountId: string; newPhone: string },
    action: string,
    after: object = {},
  ) =>
    auditOwner(tx, deps, accountId, {
      action,
      after: { phone_end: phoneEnd(newPhone), ...after },
      isOwner: false,
    });

  const close = (tx: ShopTransaction, id: string, by: string, reason: string) =>
    tx.query(
      `UPDATE auth.owner_recoveries
       SET closed_at = now(), outcome = 'rejected', closed_by = $2, close_reason = $3
       WHERE id = $1`,
      [id, by, reason],
    );

  app.get('/v1/operator/recoveries', { config }, async () => {
    const recoveries = await auth.withAuth((tx) =>
      readRecoveries(tx, `${ACTIVE} ORDER BY opened_at, id LIMIT ${MAX_ROWS}`, []),
    );
    return { recoveries: await describe(recoveries) };
  });

  app.get('/v1/operator/recoveries/:id', { config }, (request) =>
    readDetail(parse(idParams, request.params).id),
  );

  app.post('/v1/operator/recoveries/approval-code', { config }, async (request) => ({
    challengeId: await sendOtp(deps, request, operatorOf(request), approvalUse(request)),
  }));

  app.post('/v1/operator/recoveries/:id/link', { config }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { shopId, reason, evidence } = parse(linkRecoverySchema, request.body);
    const operator = operatorOf(request);
    const warned = await auth.withAuth(async (tx) => {
      const { rows } = await tx.query<{ id: string; phone: string }>(
        `SELECT a.id, a.phone_e164 AS phone FROM auth.memberships m
         JOIN auth.accounts a ON a.id = m.account_id
         WHERE m.shop_id = $1 LIMIT 1 FOR UPDATE OF a`,
        [shopId],
      );
      const [account] = rows;
      if (!account) throw new AppError(404, 'shop_not_found', 'ไม่พบร้านนี้');
      const [recovery] = await readRecoveries(tx, `id = $1 AND ${ACTIVE} FOR UPDATE`, [id]);
      if (!recovery) throw recoveryClosed();
      if (recovery.shopId === shopId) return null;
      if (recovery.shopId) {
        throw new AppError(409, 'already_linked', 'คำขอนี้ผูกกับร้านแล้ว ถ้าผิดร้านให้ปฏิเสธคำขอ');
      }
      await tx.query(
        `UPDATE auth.owner_recoveries
         SET account_id = $2, shop_id = $3, linked_by = $4, link_reason = $5, evidence = $6
         WHERE id = $1`,
        [id, account.id, shopId, operator, reason, evidence],
      );
      const { newPhone } = recovery;
      const phone = await phoneToWarn(tx, keyed, account.id);
      await record(tx, { accountId: account.id, newPhone }, 'owner.open_recovery');
      return { phone, newPhone };
    });
    if (warned?.phone) await notify(deps, request, [warned.phone], openedText(warned.newPhone));
    return readDetail(id);
  });

  app.post('/v1/operator/recoveries/:id/check', { config }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { code, name } = parse(checkRecoverySchema, request.body);
    const operator = operatorOf(request);
    // คืนผลแทนการ throw เพราะจำนวนครั้งที่ผิดต้องถูกบันทึก
    const failure = await auth.withAuth(async (tx) => {
      const recovery = await lockLinked(tx, id);
      if (recovery.checkedAt) return null;
      if (recovery.attempts >= MAX_CHECKS) return 'limit';
      const isCode = sameBytes(Buffer.from(code), Buffer.from(recoveryCode(keyed, id)));
      const match = isCode ? await matchIdCardName(tx, recovery, name) : null;
      if (!match) {
        await tx.query('UPDATE auth.owner_recoveries SET attempts = attempts + 1 WHERE id = $1', [
          id,
        ]);
        return isCode ? 'name' : 'code';
      }
      await tx.query(
        `UPDATE auth.owner_recoveries SET checked_at = now(), checked_by = $2, name_id = $3
         WHERE id = $1`,
        [id, operator, match.id],
      );
      return null;
    });
    if (failure === 'limit') {
      throw new AppError(429, 'check_limit', 'ตรวจครบ 5 ครั้งแล้ว ให้ปฏิเสธคำขอนี้');
    }
    if (failure === 'code') {
      throw new AppError(409, 'recovery_code_wrong', 'เลขคำขอไม่ตรง ให้ผู้ขออ่านจากจออีกครั้ง');
    }
    if (failure === 'name') throw nameMismatch();
    return readDetail(id);
  });

  app.post('/v1/operator/recoveries/:id/approve', { config }, async (request) => {
    const { id } = parse(idParams, request.params);
    const approval = parse(openRecoverySchema, request.body);
    const operator = operatorOf(request);
    const outcome = await auth.withAuth(async (tx) => {
      const failure = await useApproval(tx, request, approval);
      if (failure) return failure;
      const recovery = await lockLinked(tx, id);
      if (recovery.approvedAt) return null;
      if (recovery.status === 'objected') {
        throw new AppError(409, 'objection_open', 'ตัดสินข้อคัดค้านก่อนอนุมัติ');
      }
      if (!recovery.checkedAt) {
        throw new AppError(409, 'check_required', 'ตรวจผู้ขอให้ผ่านก่อนอนุมัติ');
      }
      // ชื่อที่บันทึกก่อนได้ร้าน กฎเดียวกับการตัดสินข้อคัดค้าน คนที่ใส่ชื่อทีหลังจึงดักหน้าเจ้าของไม่ได้
      const rivals = (await readRivals(tx, recovery)).filter(({ isApproved }) => isApproved);
      if (rivals.some(({ isLater }) => !isLater)) {
        throw new AppError(
          409,
          'other_approved',
          'ร้านนี้มีคำขออื่นที่อนุมัติไว้แล้ว และชื่อของคำขอนั้นบันทึกไว้ก่อนหรือเป็นชื่อเดียวกัน',
        );
      }
      // ไม่มีเครื่องยืนยัน จึงให้เวลาคัดค้านนานขึ้น
      const days = recovery.deviceId ? 7 : 14;
      const { rows } = await tx.query<{ effectiveAt: Date }>(
        `UPDATE auth.owner_recoveries SET approved_at = now(), approved_by = $2,
           effective_at = now() + make_interval(days => $3)
         WHERE id = $1 RETURNING effective_at AS "effectiveAt"`,
        [id, operator, days],
      );
      const effectiveAt = rows[0]?.effectiveAt ?? new Date();
      const { accountId } = recovery;
      for (const { id: rivalId, newPhone } of rivals) {
        await close(tx, rivalId, operator, 'มีคำขอที่ชื่อบันทึกไว้ก่อน');
        await record(tx, { accountId, newPhone }, 'owner.reject_recovery');
      }
      await record(tx, recovery, 'owner.approve_recovery', {
        effective_at: effectiveAt.toISOString(),
      });
      const phone = await readAccountPhone(tx, recovery.accountId);
      return { phone, newPhone: recovery.newPhone, when: dayText.format(effectiveAt) };
    });
    if (typeof outcome === 'string') throw otpError(outcome);
    if (outcome) {
      const { phone, newPhone, when } = outcome;
      const text = `ร้าน POS ของคุณจะย้ายไปเบอร์ลงท้าย ${phoneEnd(newPhone)} หลัง ${when} ถ้าไม่ใช่คุณ ให้เข้าใช้ POS ด้วยเบอร์นี้แล้วคัดค้านก่อนเวลานั้น`;
      await notify(deps, request, [phone], text);
      await notify(deps, request, [newPhone], `รับร้าน POS คืนได้หลัง ${when} โดยเข้าใช้ด้วยเบอร์นี้`);
    }
    return readDetail(id);
  });

  app.post('/v1/operator/recoveries/:id/reject', { config }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { reason } = parse(rejectRecoverySchema, request.body);
    const operator = operatorOf(request);
    await auth.withAuth(async (tx) => {
      const recovery = await lockRecovery(tx, id);
      if (!recovery) throw recoveryClosed();
      await close(tx, id, operator, reason);
      const { accountId, newPhone } = recovery;
      if (accountId) await record(tx, { accountId, newPhone }, 'owner.reject_recovery');
    });
    return { status: 'ok' };
  });

  app.post('/v1/operator/recoveries/:id/settle', { config }, async (request) => {
    const { id } = parse(idParams, request.params);
    const input = parse(settleObjectionSchema, request.body);
    const operator = operatorOf(request);
    const outcome = await auth.withAuth(async (tx) => {
      const failure = await useApproval(tx, request, input);
      if (failure) return failure;
      const recovery = await lockLinked(tx, id);
      if (recovery.status !== 'objected') {
        throw new AppError(409, 'no_objection', 'ข้อคัดค้านนี้ตัดสินไปแล้ว');
      }
      if (!recovery.nameId) {
        throw new AppError(409, 'check_required', 'ตรวจผู้ขอให้ผ่านก่อน หรือปฏิเสธคำขอ');
      }
      const isEarly = Date.now() < (recovery.objectedAt?.getTime() ?? 0) + ABSENT_MS;
      if (input.result === 'absent' && isEarly) {
        throw new AppError(409, 'too_early', 'ต้องให้เวลาผู้คัดค้านมาตรวจอย่างน้อย 3 วัน');
      }
      if (input.result === 'passed') {
        const objector = await matchIdCardName(tx, recovery, input.name);
        if (!objector) return 'mismatch';
        const { rows } = await tx.query<{ recordedAt: Date }>(
          'SELECT recorded_at AS "recordedAt" FROM auth.id_card_names WHERE id = $1',
          [recovery.nameId],
        );
        // ชื่อที่บันทึกก่อนได้ร้าน คนที่เข้ามาทีหลังแล้วใส่ชื่อตัวเองจึงไม่ชนะ ชื่อเดียวกันคือเจ้าของไม่ย้าย
        const claimantAt = rows[0]?.recordedAt;
        if (!claimantAt || objector.recordedAt <= claimantAt) {
          await close(tx, id, operator, 'ผู้คัดค้านเป็นเจ้าของ');
          await record(tx, recovery, 'owner.reject_recovery');
          return 'rejected';
        }
      }
      await tx.query(
        `UPDATE auth.owner_recoveries SET settled_at = now(), settled_by = $2, settle_result = $3,
           settle_reason = $4, effective_at = greatest(effective_at, now()) WHERE id = $1`,
        [id, operator, input.result, 'reason' in input ? input.reason : null],
      );
      await record(tx, recovery, 'owner.settle_recovery');
      return 'continued';
    });
    if (outcome === 'mismatch') throw nameMismatch();
    if (outcome === 'expired' || outcome === 'wrong' || outcome === 'limit') {
      throw otpError(outcome);
    }
    return { status: outcome };
  });
}
