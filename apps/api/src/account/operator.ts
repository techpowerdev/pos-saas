import {
  MEMBERSHIP_PLAN_MONTHS,
  MEMBERSHIP_WARNING_DAYS,
  type MembershipNotice,
  type OperatorMemberships,
  type OperatorShopDetail,
  operatorMembershipsSchema,
  operatorSearchSchema,
  operatorShopDetailSchema,
  recordMembershipPaymentSchema,
  rejectMembershipNoticeSchema,
  voidMembershipPaymentSchema,
} from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { operatorOf } from './identity.ts';
import {
  describeEntitlement,
  extendMembership,
  lockMembership,
  type MembershipShop,
  nextPeriod,
  OPEN_NOTICE,
  readMembershipShop,
  readNotices,
  readPayments,
  requirePaidAt,
  SHOP_COLUMNS,
} from './membership-store.ts';
import { parse, parseQuery } from './validate.ts';

const shopParams = z.object({ shopId: z.guid() });
// รหัสรายการมาจากแอปของร้าน สองร้านจึงใช้รหัสเดียวกันได้ ต้องระบุร้านเสมอ
const itemParams = shopParams.extend({ id: z.guid() });

const MAX_ROWS = 100;

const describeShop = (shop: MembershipShop) => ({
  id: shop.id,
  name: shop.name,
  entitlement: describeEntitlement(shop),
});

const describeNotice = (shop: MembershipShop, notice: MembershipNotice) => ({
  ...notice,
  paidUntilIfConfirmed: nextPeriod(shop, new Date(notice.transferredAt), {
    months: MEMBERSHIP_PLAN_MONTHS[notice.plan],
  }).to,
});

async function readDetail(tx: ShopTransaction, shopId: string): Promise<OperatorShopDetail> {
  const shop = await readMembershipShop(tx, shopId);
  if (!shop) throw new AppError(404, 'not_found', 'ไม่พบร้านนี้');
  const notices = await readNotices(tx, `shop_id = $1 AND ${OPEN_NOTICE}`, [shopId]);
  return operatorShopDetailSchema.parse({
    ...describeShop(shop),
    notices: notices.map((notice) => describeNotice(shop, notice)),
    payments: await readPayments(tx, shopId),
  });
}

/** รายการที่ยังรอตรวจ หรือที่ปิดไปแล้วด้วยผลเดียวกัน */
async function requireNotice(
  tx: ShopTransaction,
  shopId: string,
  id: string,
  result: 'confirmed' | 'rejected',
) {
  const [notice] = await readNotices(tx, 'shop_id = $1 AND id = $2', [shopId, id]);
  if (!notice) throw new AppError(404, 'not_found', 'ไม่พบรายการนี้');
  if (notice.status !== result) {
    const text = notice.status === 'cancelled' ? 'ร้านยกเลิกรายการนี้แล้ว' : 'รายการนี้ตรวจไปแล้ว';
    throw new AppError(409, 'notice_closed', text);
  }
  return notice;
}

export function registerOperator(app: FastifyInstance, { billing }: AccountDeps): void {
  const config = { access: 'operator' } as const;

  app.get('/v1/operator/memberships', { config }, (request) => {
    const { search } = parseQuery(operatorSearchSchema, request.query);
    return billing.withBilling(async (tx): Promise<OperatorMemberships> => {
      const notices = await readNotices(
        tx,
        `${OPEN_NOTICE} ORDER BY created_at, id LIMIT ${MAX_ROWS}`,
        [],
      );
      const { rows: noticeShops } = await tx.query<MembershipShop>(
        `SELECT ${SHOP_COLUMNS} FROM pos.shops s LEFT JOIN pos.entitlements e ON e.shop_id = s.id
         WHERE s.id = ANY($1)`,
        [notices.map((notice) => notice.shopId)],
      );
      const byId = new Map(noticeShops.map((shop) => [shop.id, shop]));
      // ไม่ได้ค้นหาคือร้านที่ใกล้หมดหรือหมดแล้ว ร้านที่เลิกใช้ไปนานจึงอยู่ท้ายรายการ
      const { rows: shops } = await tx.query<MembershipShop>(
        `SELECT ${SHOP_COLUMNS} FROM pos.shops s LEFT JOIN pos.entitlements e ON e.shop_id = s.id
         WHERE CASE WHEN $1 = ''
                    THEN e.paid_until <= (now() AT TIME ZONE s.timezone)::date + $2::int
                    ELSE strpos(lower(s.name), lower($1)) > 0 END
         ORDER BY e.paid_until DESC NULLS LAST, s.id LIMIT ${MAX_ROWS}`,
        [search, MEMBERSHIP_WARNING_DAYS],
      );
      return operatorMembershipsSchema.parse({
        notices: notices.flatMap((notice) => {
          const shop = byId.get(notice.shopId);
          return shop ? [{ ...describeNotice(shop, notice), shop: describeShop(shop) }] : [];
        }),
        shops: shops.map(describeShop),
      });
    });
  });

  app.get('/v1/operator/shops/:shopId', { config }, (request) => {
    const { shopId } = parse(shopParams, request.params);
    return billing.withBilling((tx) => readDetail(tx, shopId));
  });

  app.post('/v1/operator/shops/:shopId/notices/:id/confirm', { config }, (request) => {
    const { shopId, id } = parse(itemParams, request.params);
    const phone = operatorOf(request);
    return billing.withBilling(async (tx) => {
      const shop = await lockMembership(tx, shopId);
      const { rowCount } = await tx.query(
        `UPDATE pos.subscription_notices SET confirmed_at = now(), reviewed_by = $3
         WHERE shop_id = $1 AND id = $2 AND ${OPEN_NOTICE}`,
        [shopId, id, phone],
      );
      const notice = await requireNotice(tx, shopId, id, 'confirmed');
      if (rowCount) {
        const isExtended = await extendMembership(tx, shop, {
          // ใช้รหัสของการแจ้ง ยืนยันซ้ำจึงไม่มีการจ่ายที่สอง
          id,
          plan: notice.plan,
          method: 'transfer',
          amountSatang: notice.amountSatang,
          paidAt: new Date(notice.transferredAt),
          length: { months: MEMBERSHIP_PLAN_MONTHS[notice.plan] },
          note: null,
          recordedBy: phone,
        });
        if (!isExtended) {
          throw new AppError(
            409,
            'payment_exists',
            'รายการนี้ซ้ำกับการจ่ายเดิม ยังไม่ได้ต่ออายุ ให้แจ้งกลับร้านแล้วบันทึกการจ่ายเอง',
          );
        }
        return readDetail(tx, shopId);
      }
      const payment = (await readPayments(tx, shopId)).find((item) => item.id === id);
      if (payment?.voidedAt) {
        throw new AppError(409, 'payment_voided', 'การจ่ายนี้ถูกยกเลิกแล้ว ถ้าเงินเข้าจริงให้บันทึกการจ่ายเอง');
      }
      return readDetail(tx, shopId);
    });
  });

  app.post('/v1/operator/shops/:shopId/notices/:id/reject', { config }, (request) => {
    const { shopId, id } = parse(itemParams, request.params);
    const { reason } = parse(rejectMembershipNoticeSchema, request.body);
    const phone = operatorOf(request);
    return billing.withBilling(async (tx) => {
      await tx.query(
        `UPDATE pos.subscription_notices
         SET rejected_at = now(), reject_reason = $4, reviewed_by = $3
         WHERE shop_id = $1 AND id = $2 AND ${OPEN_NOTICE}`,
        [shopId, id, phone, reason],
      );
      await requireNotice(tx, shopId, id, 'rejected');
      return readDetail(tx, shopId);
    });
  });

  app.post('/v1/operator/shops/:shopId/payments', { config }, (request) => {
    const { shopId } = parse(shopParams, request.params);
    const input = parse(recordMembershipPaymentSchema, request.body);
    const recordedBy = operatorOf(request);
    if (input.method !== 'free') requirePaidAt(input.paidAt);
    return billing.withBilling(async (tx) => {
      const shop = await lockMembership(tx, shopId);
      const { id, method, note } = input;
      await extendMembership(
        tx,
        shop,
        input.method === 'free'
          ? {
              id,
              plan: 'free',
              method,
              amountSatang: 0,
              paidAt: new Date(),
              length: { days: input.days },
              note,
              recordedBy,
            }
          : {
              id,
              plan: input.plan,
              method,
              amountSatang: input.amountSatang,
              paidAt: new Date(input.paidAt),
              length: { months: MEMBERSHIP_PLAN_MONTHS[input.plan] },
              note,
              recordedBy,
            },
      );
      return readDetail(tx, shopId);
    });
  });

  app.post('/v1/operator/shops/:shopId/payments/:id/void', { config }, (request) => {
    const { shopId, id } = parse(itemParams, request.params);
    const { reason } = parse(voidMembershipPaymentSchema, request.body);
    const phone = operatorOf(request);
    return billing.withBilling(async (tx) => {
      await lockMembership(tx, shopId);
      const { rows } = await tx.query<{
        latest: boolean;
        voided: boolean;
        previous_plan: string | null;
        previous_paid_until: string | null;
      }>(
        `SELECT voided_at IS NOT NULL AS voided, previous_plan,
                previous_paid_until::text AS previous_paid_until,
                id = (SELECT id FROM pos.subscription_payments
                      WHERE shop_id = $1 AND voided_at IS NULL
                      ORDER BY recorded_at DESC, id LIMIT 1) AS latest
         FROM pos.subscription_payments WHERE shop_id = $1 AND id = $2`,
        [shopId, id],
      );
      const payment = rows[0];
      if (!payment) throw new AppError(404, 'not_found', 'ไม่พบรายการนี้');
      if (payment.voided) return readDetail(tx, shopId);
      if (!payment.latest) {
        throw new AppError(409, 'not_latest', 'ยกเลิกได้เฉพาะรายการล่าสุด กรุณายกเลิกรายการที่ใหม่กว่าก่อน');
      }
      await tx.query(
        `UPDATE pos.subscription_payments SET voided_at = now(), voided_by = $3, void_reason = $4
         WHERE shop_id = $1 AND id = $2`,
        [shopId, id, phone, reason],
      );
      if (payment.previous_paid_until === null) {
        await tx.query('DELETE FROM pos.entitlements WHERE shop_id = $1', [shopId]);
      } else {
        await tx.query(
          `UPDATE pos.entitlements SET plan = $2, paid_until = $3, updated_at = now()
           WHERE shop_id = $1`,
          [shopId, payment.previous_plan, payment.previous_paid_until],
        );
      }
      return readDetail(tx, shopId);
    });
  });
}
