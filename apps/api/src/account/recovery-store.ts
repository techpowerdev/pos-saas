import { isSameIdCardName, type OperatorRecovery } from '@pos/core';
import type { FastifyRequest } from 'fastify';
import { AppError, type AuthDatabase, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import type { Keyed } from './secrets.ts';

/** ทีมงานต้องอนุมัติใน 14 วัน และผู้ขอต้องรับร้านใน 14 วันหลังครบกำหนด */
export const ACTIVE = `closed_at IS NULL AND
  CASE WHEN approved_at IS NULL THEN opened_at ELSE effective_at END > now() - interval '14 days'`;

export const MAX_CHECKS = 5;

export type Recovery = {
  id: string;
  accountId: string | null;
  shopId: string | null;
  deviceId: string | null;
  newPhone: string;
  openedAt: Date;
  attempts: number;
  nameId: string | null;
  checkedAt: Date | null;
  approvedAt: Date | null;
  effectiveAt: Date | null;
  objectedAt: Date | null;
  settledAt: Date | null;
  linkReason: string | null;
  evidence: string[] | null;
  expiresAt: Date;
  status: OperatorRecovery['status'];
  isRejected: boolean;
};
export const RECOVERY_COLUMNS = `id, account_id AS "accountId", shop_id AS "shopId",
  device_id AS "deviceId", new_phone_e164 AS "newPhone", opened_at AS "openedAt", attempts,
  name_id AS "nameId", checked_at AS "checkedAt", approved_at AS "approvedAt",
  effective_at AS "effectiveAt", objected_at AS "objectedAt", settled_at AS "settledAt",
  link_reason AS "linkReason", evidence,
  coalesce(effective_at, opened_at) + interval '14 days' AS "expiresAt",
  CASE WHEN objected_at IS NOT NULL AND settled_at IS NULL THEN 'objected'
       WHEN approved_at IS NULL THEN CASE WHEN checked_at IS NULL THEN 'review' ELSE 'checked' END
       WHEN effective_at > now() THEN 'waiting' ELSE 'ready' END AS status,
  outcome IS NOT DISTINCT FROM 'rejected' AS "isRejected"`;

/** `where` มาจากโค้ดเท่านั้น */
export async function readRecoveries(
  tx: ShopTransaction,
  where: string,
  values: unknown[],
): Promise<Recovery[]> {
  const { rows } = await tx.query<Recovery>(
    `SELECT ${RECOVERY_COLUMNS} FROM auth.owner_recoveries WHERE ${where}`,
    values,
  );
  return rows;
}

/** ล็อกบัญชีก่อนแถวคำขอเสมอ ลำดับเดียวกับการเปลี่ยนเบอร์ คืน null ถ้าคำขอจบหรือหมดอายุแล้ว */
export async function lockRecovery(tx: ShopTransaction, id: string): Promise<Recovery | null> {
  // อ่านซ้ำหลังล็อก เพราะคำขอที่เครื่องหายอาจเพิ่งถูกผูกกับร้าน
  for (;;) {
    const [found] = await readRecoveries(tx, 'id = $1', [id]);
    if (!found) return null;
    if (found.accountId) {
      await tx.query('SELECT 1 FROM auth.accounts WHERE id = $1 FOR UPDATE', [found.accountId]);
    }
    const [locked] = await readRecoveries(tx, `id = $1 AND ${ACTIVE} FOR UPDATE`, [id]);
    if (!locked || locked.accountId === found.accountId) return locked ?? null;
  }
}

/** คิดจากรหัสคำขอ จึงแสดงซ้ำได้โดยไม่ต้องเก็บเลขไว้ในฐานข้อมูล */
export const recoveryCode = (keyed: Keyed, id: string) =>
  (keyed('recovery-code', id).readBigUInt64BE() % 100_000_000n).toString().padStart(8, '0');

export type NameMatch = { id: string; recordedAt: Date };

/**
 * หาชื่อที่ตรงกับบัตร คืนแถวที่บันทึกก่อนสุด
 * ชื่อที่เพิ่งแก้ใช้ไม่ได้ คนที่เข้าร้านได้ชั่วคราวจึงใส่ชื่อตัวเองแล้วขอกู้ร้านทันทีไม่ได้
 */
export async function matchIdCardName(
  tx: ShopTransaction,
  { accountId, openedAt }: Recovery,
  name: string,
): Promise<NameMatch | null> {
  const { rows } = await tx.query<NameMatch & { name: string }>(
    `SELECT id, name, recorded_at AS "recordedAt" FROM auth.id_card_names
     WHERE account_id = $1 AND retired_at IS NULL
       AND (from_signup OR recorded_at <= $2::timestamptz - interval '30 days')
     ORDER BY recorded_at, id`,
    [accountId, openedAt],
  );
  return rows.find((row) => isSameIdCardName(row.name, name)) ?? null;
}

/**
 * คำขออื่นของร้านที่ตรวจชื่อผ่านแล้ว `isEarlier` คือใช้ชื่อที่บันทึกก่อนชื่อของคำขอนี้
 * ผู้เรียกล็อกบัญชีแล้ว
 */
export async function readRivals(tx: ShopTransaction, { id, accountId, nameId }: Recovery) {
  const { rows } = await tx.query<{
    id: string;
    newPhone: string;
    isApproved: boolean;
    isEarlier: boolean;
    isLater: boolean;
  }>(
    `SELECT r.id, r.new_phone_e164 AS "newPhone", r.approved_at IS NOT NULL AS "isApproved",
            theirs.recorded_at < mine.recorded_at AS "isEarlier",
            theirs.recorded_at > mine.recorded_at AS "isLater"
     FROM auth.owner_recoveries r
     JOIN auth.id_card_names theirs ON theirs.id = r.name_id
     JOIN auth.id_card_names mine ON mine.id = $3
     WHERE r.account_id = $1 AND r.id <> $2 AND ${ACTIVE}`,
    [accountId, id, nameId],
  );
  return rows;
}

/** ทีมงานอนุมัติแล้วและยังไม่จบ */
export async function isRecovering(
  tx: ShopTransaction,
  target: { accountId: string } | { shopId: string },
): Promise<boolean> {
  const byAccount = 'accountId' in target;
  const { rowCount } = await tx.query(
    `SELECT 1 FROM auth.owner_recoveries WHERE approved_at IS NOT NULL AND ${ACTIVE}
       AND ${byAccount ? 'account_id = $1' : 'account_id IN (SELECT account_id FROM auth.memberships WHERE shop_id = $1)'}`,
    [byAccount ? target.accountId : target.shopId],
  );
  return rowCount !== 0;
}

export const recoveringError = () =>
  new AppError(409, 'owner_recovering', 'มีคำขอเปลี่ยนเบอร์เจ้าของที่รอมีผล จึงแก้เรื่องนี้ไม่ได้จนกว่าคำขอจะจบ');

/** เรื่องที่ใช้ยึดร้านหรือเงินได้หยุดไว้ก่อน จนรู้ว่าใครเป็นเจ้าของ (spec A7) */
export async function requireNotRecovering(auth: AuthDatabase, shopId: string): Promise<void> {
  if (await auth.withAuth((tx) => isRecovering(tx, { shopId }))) throw recoveringError();
}

/** เบอร์เดิมเอาเบอร์กลับ นับเป็นการคัดค้านแม้เคยตัดสินไปแล้ว ผู้เรียกล็อกบัญชีแล้ว */
export const objectByRestore = (tx: ShopTransaction, accountId: string) =>
  tx.query(
    `UPDATE auth.owner_recoveries
     SET objected_at = clock_timestamp(), settled_at = NULL, settled_by = NULL,
         settle_result = NULL, settle_reason = NULL
     WHERE account_id = $1 AND ${ACTIVE}`,
    [accountId],
  );

export async function readAccountPhone(tx: ShopTransaction, accountId: string): Promise<string> {
  const { rows } = await tx.query<{ phone: string }>(
    'SELECT phone_e164 AS phone FROM auth.accounts WHERE id = $1',
    [accountId],
  );
  return rows[0]?.phone ?? '';
}

/** เรียกหลังบันทึกแล้วเท่านั้น ส่งไม่สำเร็จไม่ทำให้ขั้นตอนหยุด */
export async function notify(
  { sendSms }: Pick<AccountDeps, 'sendSms'>,
  request: FastifyRequest,
  phones: readonly string[],
  text: string,
): Promise<void> {
  await Promise.all(
    phones.map((phone) =>
      sendSms(phone, text).catch((error: unknown) => {
        const reason = error instanceof Error ? error.name : 'unknown';
        request.log.error({ reason }, 'recovery notice failed');
      }),
    ),
  );
}

export const recoveryClosed = () =>
  new AppError(409, 'recovery_closed', 'คำขอนี้จบหรือหมดอายุแล้ว กรุณาเปิดหน้านี้ใหม่');
