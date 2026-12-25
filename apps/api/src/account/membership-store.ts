import {
  addDays,
  businessDate,
  type Entitlement,
  type MembershipLength,
  type MembershipNotice,
  membershipPeriod,
  membershipState,
} from '@pos/core';
import { AppError, type ShopTransaction } from '../platform/index.ts';

/** ข้อมูลที่ใช้คิดวันของร้านหนึ่งร้าน */
export type MembershipShop = {
  id: string;
  name: string;
  timeZone: string;
  dayCutover: string;
  plan: string | null;
  paidUntil: string | null;
  graceDays: number | null;
};

/** ใช้กับ `FROM pos.shops s LEFT JOIN pos.entitlements e ON e.shop_id = s.id` */
export const SHOP_COLUMNS = `s.id, s.name, s.timezone AS "timeZone", s.day_cutover::text AS "dayCutover",
  e.plan, e.paid_until::text AS "paidUntil", e.grace_days AS "graceDays"`;

export async function readMembershipShop(
  tx: ShopTransaction,
  shopId: string,
): Promise<MembershipShop | undefined> {
  const { rows } = await tx.query<MembershipShop>(
    `SELECT ${SHOP_COLUMNS} FROM pos.shops s LEFT JOIN pos.entitlements e ON e.shop_id = s.id
     WHERE s.id = $1`,
    [shopId],
  );
  return rows[0];
}

export const shopDate = ({ timeZone, dayCutover }: MembershipShop, at: Date): string =>
  businessDate({ at, timeZone, dayCutover });

const entitlementOf = ({ paidUntil, graceDays }: MembershipShop): Entitlement | null =>
  paidUntil === null || graceDays === null ? null : { paidUntil, graceDays };

/** สิทธิ์ใช้งานพร้อมสถานะของวันนี้ */
export function describeEntitlement(shop: MembershipShop) {
  const entitlement = entitlementOf(shop);
  if (!entitlement || shop.plan === null) return null;
  return {
    plan: shop.plan,
    ...entitlement,
    ...membershipState(entitlement, shopDate(shop, new Date())),
  };
}

/** ช่วงที่จะได้ถ้าเงินเข้าเวลานั้น เวลาในอนาคตนับเป็นวันนี้ */
export function nextPeriod(shop: MembershipShop, paidAt: Date, length: MembershipLength) {
  const paidOn = shopDate(shop, new Date(Math.min(paidAt.getTime(), Date.now())));
  return membershipPeriod({ entitlement: entitlementOf(shop), paidOn, length });
}

const DAY_MS = 86_400_000;
const CLOCK_SKEW_MS = 5 * 60_000;
/** เก่ากว่านี้น่าจะใส่วันผิด */
const MAX_PAID_AGE_MS = 60 * DAY_MS;

export function requirePaidAt(paidAt: string): void {
  const age = Date.now() - Date.parse(paidAt);
  if (age >= -CLOCK_SKEW_MS && age <= MAX_PAID_AGE_MS) return;
  throw new AppError(400, 'bad_request', 'วันเวลาที่จ่ายต้องไม่อยู่ในอนาคตและย้อนหลังไม่เกิน 60 วัน');
}

type NoticeRow = Omit<MembershipNotice, 'transferredAt' | 'createdAt' | 'amountSatang'> & {
  shopId: string;
  amountSatang: string;
  transferredAt: Date;
  createdAt: Date;
};

export const OPEN_NOTICE = 'num_nonnulls(cancelled_at, confirmed_at, rejected_at) = 0';
export const NOTICE_COLUMNS = `shop_id AS "shopId", id, plan, amount_satang AS "amountSatang",
  payer_name AS "payerName", transferred_at AS "transferredAt", created_at AS "createdAt",
  reject_reason AS "rejectReason",
  CASE WHEN confirmed_at IS NOT NULL THEN 'confirmed' WHEN rejected_at IS NOT NULL THEN 'rejected'
       WHEN cancelled_at IS NOT NULL THEN 'cancelled' ELSE 'pending' END AS status`;

/** `where` มาจากโค้ดเท่านั้น */
export async function readNotices(
  tx: ShopTransaction,
  where: string,
  values: unknown[],
): Promise<(MembershipNotice & { shopId: string })[]> {
  const { rows } = await tx.query<NoticeRow>(
    `SELECT ${NOTICE_COLUMNS} FROM pos.subscription_notices WHERE ${where}`,
    values,
  );
  return rows.map((row) => ({
    ...row,
    amountSatang: Number(row.amountSatang),
    transferredAt: row.transferredAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  }));
}

type PaymentRow = {
  id: string;
  plan: string;
  method: string;
  amountSatang: string;
  periodFrom: string;
  periodTo: string;
  paidAt: Date;
  note: string | null;
  recordedAt: Date;
  recordedBy: string;
  voidedBy: string | null;
  voidedAt: Date | null;
  voidReason: string | null;
};

/** การจ่ายล่าสุดก่อน รวมรายการที่ยกเลิกแล้ว */
export async function readPayments(tx: ShopTransaction, shopId: string) {
  const { rows } = await tx.query<PaymentRow>(
    `SELECT id, plan, method, amount_satang AS "amountSatang", period_from::text AS "periodFrom",
            period_to::text AS "periodTo", paid_at AS "paidAt", note, recorded_at AS "recordedAt",
            recorded_by AS "recordedBy", voided_by AS "voidedBy",
            voided_at AS "voidedAt", void_reason AS "voidReason"
     FROM pos.subscription_payments WHERE shop_id = $1 ORDER BY recorded_at DESC, id LIMIT 60`,
    [shopId],
  );
  return rows.map((row) => ({
    ...row,
    amountSatang: Number(row.amountSatang),
    paidAt: row.paidAt.toISOString(),
    recordedAt: row.recordedAt.toISOString(),
    voidedAt: row.voidedAt?.toISOString() ?? null,
  }));
}

/** แก้สิทธิ์ของร้านทีละคำสั่ง ใช้ล็อกแทนการล็อกแถว เพราะร้านอาจยังไม่มีแถวสิทธิ์ */
export async function lockMembership(tx: ShopTransaction, shopId: string): Promise<MembershipShop> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`membership:${shopId}`]);
  const shop = await readMembershipShop(tx, shopId);
  if (!shop) throw new AppError(404, 'not_found', 'ไม่พบร้านนี้');
  return shop;
}

/** เรียกซ้ำได้ ร้านหนึ่งได้ช่วงทดลองครั้งเดียว */
export async function startTrial(
  tx: ShopTransaction,
  shopId: string,
  trialDays: number,
): Promise<void> {
  const shop = await lockMembership(tx, shopId);
  await tx.query(
    `INSERT INTO pos.entitlements (shop_id, plan, paid_until) VALUES ($1, 'trial', $2)
     ON CONFLICT DO NOTHING`,
    [shopId, addDays(shopDate(shop, new Date()), trialDays)],
  );
}

type NewPayment = {
  id: string;
  plan: string;
  method: string;
  amountSatang: number;
  paidAt: Date;
  length: MembershipLength;
  note: string | null;
  recordedBy: string;
};

/** บันทึกการจ่ายและเลื่อนวันหมดอายุ ต้องเรียกหลัง `lockMembership`
 * คืนเท็จถ้ามีการจ่ายรหัสนี้อยู่แล้ว ซึ่งไม่ต่ออายุซ้ำ */
export async function extendMembership(
  tx: ShopTransaction,
  shop: MembershipShop,
  payment: NewPayment,
): Promise<boolean> {
  const { from, to } = nextPeriod(shop, payment.paidAt, payment.length);
  const { rowCount } = await tx.query(
    `INSERT INTO pos.subscription_payments
       (shop_id, id, plan, amount_satang, period_from, period_to, method, recorded_by, paid_at,
        note, previous_plan, previous_paid_until)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT DO NOTHING`,
    [
      shop.id,
      payment.id,
      payment.plan,
      payment.amountSatang,
      from,
      to,
      payment.method,
      payment.recordedBy,
      payment.paidAt,
      payment.note,
      shop.plan,
      shop.paidUntil,
    ],
  );
  if (!rowCount) return false;
  await tx.query(
    `INSERT INTO pos.entitlements (shop_id, plan, paid_until) VALUES ($1, $2, $3)
     ON CONFLICT (shop_id) DO UPDATE SET plan = $2, paid_until = $3, updated_at = now()`,
    [shop.id, payment.plan, to],
  );
  return true;
}
