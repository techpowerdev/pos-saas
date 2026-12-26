import { phoneEnd } from '@pos/core';
import type { ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { audit } from './audit.ts';
import { isRecovering, objectByRestore } from './recovery-store.ts';

/** การเปลี่ยนเบอร์ที่เบอร์เดิมยังเอากลับได้ */
export type PhoneChange = {
  id: string;
  accountId: string;
  oldPhone: string;
  newPhone: string;
  changedAt: Date;
  restorableUntil: Date;
};

const RESTORABLE = 'restored_at IS NULL AND closed_at IS NULL AND restorable_until > now()';
const CHANGE_COLUMNS = `id, account_id AS "accountId", old_phone_e164 AS "oldPhone",
  new_phone_e164 AS "newPhone", changed_at AS "changedAt", restorable_until AS "restorableUntil"`;

/**
 * เข้าใช้ เปลี่ยนเบอร์ และเอาเบอร์กลับ ทำทีละคำขอต่อเบอร์ ล็อกหลังตรวจรหัสเสมอ
 * ลำดับทุกที่คือ รหัส ตัวนับ เบอร์ (เรียงตามตัวอักษร) แล้วจึงบัญชี จึงไม่รอกันเอง
 */
export async function lockPhones(tx: ShopTransaction, ...phones: string[]): Promise<void> {
  for (const phone of phones.sort()) {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`phone:${phone}`]);
  }
}

export async function findByOldPhone(
  tx: ShopTransaction,
  phone: string,
): Promise<PhoneChange | null> {
  const { rows } = await tx.query<PhoneChange>(
    `SELECT ${CHANGE_COLUMNS} FROM auth.phone_changes
     WHERE old_phone_e164 = $1 AND ${RESTORABLE}`,
    [phone],
  );
  return rows[0] ?? null;
}

/** ล็อกเบอร์ที่กำลังเข้าใช้ แล้วดูว่าเพิ่งถูกเปลี่ยนออกจากร้านหรือไม่ */
export async function lockPhoneChange(
  tx: ShopTransaction,
  phone: string,
): Promise<PhoneChange | null> {
  await lockPhones(tx, phone);
  return findByOldPhone(tx, phone);
}

/** การเปลี่ยนครั้งล่าสุดที่ยังมีผล และยังเอากลับได้หรือไม่ */
export async function readLatestChange(tx: ShopTransaction, accountId: string) {
  const { rows } = await tx.query<PhoneChange & { restorable: boolean }>(
    `SELECT ${CHANGE_COLUMNS}, ${RESTORABLE} AS restorable FROM auth.phone_changes
     WHERE account_id = $1 AND restored_at IS NULL AND closed_at IS NULL ORDER BY changed_at DESC LIMIT 1`,
    [accountId],
  );
  return rows[0] ?? null;
}

type OwnerEntry = {
  action: string;
  before?: object;
  after?: object;
  deviceId?: string | undefined;
  /** ทำโดยเจ้าของที่เข้าใช้อยู่ ไม่ใช่ผู้ขอกู้ร้านหรือทีมงาน */
  isOwner: boolean;
};

/**
 * เขียนประวัติในทุกร้านของบัญชี อยู่คนละการเชื่อมต่อ จึงต้องเป็นขั้นสุดท้าย
 * ถ้าเขียนไม่ได้ สิ่งที่ทำก็ไม่มีผล
 */
export async function auditOwner(
  tx: ShopTransaction,
  { database }: Pick<AccountDeps, 'database'>,
  accountId: string,
  { isOwner, ...entry }: OwnerEntry,
  work: (shopTx: ShopTransaction, staffId: string) => Promise<unknown> = async () => {},
): Promise<void> {
  const { rows } = await tx.query<{ shop_id: string; staff_id: string }>(
    'SELECT shop_id, staff_id FROM auth.memberships WHERE account_id = $1',
    [accountId],
  );
  for (const { shop_id: shopId, staff_id: staffId } of rows) {
    await database.withShop(shopId, async (shopTx) => {
      await work(shopTx, staffId);
      await audit(shopTx, {
        ...entry,
        shopId,
        staffId: isOwner ? staffId : null,
        entity: 'staff',
        entityId: staffId,
      });
    });
  }
}

const phoneEnds = (before: string, after: string) => ({
  before: { phone_end: phoneEnd(before) },
  after: { phone_end: phoneEnd(after) },
});

type PhoneHolder = 'nobody' | 'shop' | { emptyAccountId: string };

/** ใครถือเบอร์นี้อยู่ ผู้เรียกต้องล็อกเบอร์แล้ว */
export async function lockPhoneHolder(tx: ShopTransaction, phone: string): Promise<PhoneHolder> {
  if (await findByOldPhone(tx, phone)) return 'shop';
  const { rows } = await tx.query<{ id: string; disabled: boolean }>(
    `SELECT id, disabled_at IS NOT NULL AS disabled FROM auth.accounts
     WHERE phone_e164 = $1 FOR UPDATE`,
    [phone],
  );
  const holder = rows[0];
  if (!holder) return 'nobody';
  if (holder.disabled) return 'shop';
  // อ่านหลังได้ล็อกบัญชี ร้านที่กำลังสมัครพร้อมกันจึงเสร็จก่อนหรือถูกปฏิเสธ
  const { rowCount } = await tx.query(
    `SELECT 1 FROM auth.shop_signups WHERE account_id = $1
     UNION ALL SELECT 1 FROM auth.memberships WHERE account_id = $1`,
    [holder.id],
  );
  return rowCount ? 'shop' : { emptyAccountId: holder.id };
}

/** ปล่อยเบอร์ของบัญชีเปล่าที่เกิดจากการลองเข้าใช้ คืน false ถ้าเบอร์นี้เป็นของร้านอื่น */
export async function releasePhone(tx: ShopTransaction, phone: string): Promise<boolean> {
  const holder = await lockPhoneHolder(tx, phone);
  if (holder === 'shop') return false;
  if (holder !== 'nobody') {
    await tx.query(
      'UPDATE auth.accounts SET phone_e164 = NULL, disabled_at = now() WHERE id = $1',
      [holder.emptyAccountId],
    );
  }
  return true;
}

export type ChangeFailure = 'expired' | 'wait' | 'taken' | 'recovering';

/** ผู้เรียกตรวจรหัสของทั้งสองเบอร์แล้ว */
export async function changePhone(
  tx: ShopTransaction,
  deps: AccountDeps,
  input: {
    accountId: string;
    currentChallengeId: string;
    from: string;
    to: string;
    deviceId: string | undefined;
  },
  endSessions: () => Promise<void>,
): Promise<ChangeFailure | null> {
  const { accountId, currentChallengeId, from, to, deviceId } = input;
  await lockPhones(tx, from, to);
  const { rowCount: isCurrent } = await tx.query(
    `SELECT 1 FROM auth.accounts WHERE id = $1 AND phone_e164 = $2 AND disabled_at IS NULL
     FOR UPDATE`,
    [accountId, from],
  );
  if (!isCurrent) return 'expired';
  if (await isRecovering(tx, { accountId })) return 'recovering';
  if ((await readLatestChange(tx, accountId))?.restorable) return 'wait';
  // ดูหลังได้ล็อก รหัสเบอร์เดิมที่ขอไว้ก่อนการเปลี่ยนหรือการเอากลับครั้งล่าสุดใช้ต่อไม่ได้
  const { rowCount: isStale } = await tx.query(
    `SELECT 1 FROM auth.otp_challenges o
     JOIN auth.phone_changes c ON c.account_id = o.account_id
     WHERE o.id = $1 AND o.created_at <= greatest(c.changed_at, c.restored_at, c.closed_at)`,
    [currentChallengeId],
  );
  if (isStale) return 'expired';
  if (!(await releasePhone(tx, to))) return 'taken';
  await tx.query('UPDATE auth.accounts SET phone_e164 = $2 WHERE id = $1', [accountId, to]);
  await tx.query(
    `INSERT INTO auth.phone_changes
       (id, account_id, old_phone_e164, new_phone_e164, restorable_until)
     VALUES (uuidv7(), $1, $2, $3, now() + interval '7 days')`,
    [accountId, from, to],
  );
  await endSessions();
  await auditOwner(tx, deps, accountId, {
    action: 'owner.change_phone',
    ...phoneEnds(from, to),
    deviceId,
    isOwner: true,
  });
  return null;
}

/** ผู้เรียกตรวจรหัสและล็อกเบอร์เดิมแล้ว session ของคนที่เปลี่ยนเบอร์ไปจบทั้งหมด */
export async function restorePhone(
  tx: ShopTransaction,
  deps: AccountDeps,
  { id, accountId, oldPhone, newPhone }: PhoneChange,
  deviceId: string | undefined,
): Promise<void> {
  await tx.query('UPDATE auth.accounts SET phone_e164 = $2 WHERE id = $1', [accountId, oldPhone]);
  // เวลาจริงหลังได้ล็อก ไม่ใช่เวลาเริ่ม transaction ซึ่งอาจเก่ากว่ารหัสที่ขอระหว่างรอ
  await tx.query('UPDATE auth.phone_changes SET restored_at = clock_timestamp() WHERE id = $1', [
    id,
  ]);
  await tx.query(
    'UPDATE auth.sessions SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL',
    [accountId],
  );
  // รับ SMS ที่เบอร์เดิมได้ แปลว่าเหตุผลของคำขอกู้ร้านอาจไม่จริง ทีมงานต้องตัดสินใหม่
  await objectByRestore(tx, accountId);
  await auditOwner(tx, deps, accountId, {
    action: 'owner.restore_phone',
    ...phoneEnds(newPhone, oldPhone),
    deviceId,
    isOwner: true,
  });
}
