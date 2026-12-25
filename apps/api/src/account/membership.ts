import {
  createMembershipNoticeSchema,
  MEMBERSHIP_PLAN_MONTHS,
  type Membership,
  type MembershipPlan,
  membershipSchema,
} from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { ownerOf } from './identity.ts';
import {
  describeEntitlement,
  nextPeriod,
  OPEN_NOTICE,
  readMembershipShop,
  readNotices,
  readPayments,
  requirePaidAt,
} from './membership-store.ts';
import { hit } from './rate-limit.ts';
import { parse } from './validate.ts';

/** ราคาและบัญชีที่รับเงิน มาจากตัวแปรแวดล้อม */
export type MembershipOffer = {
  promptpayId: string;
  payeeName: string;
  amounts: Record<MembershipPlan, number>;
};

const PLANS = ['month', 'year'] as const;
const DAY_SECONDS = 86_400;
const MAX_NOTICES_PER_DAY = 20;

const idParams = z.object({ id: z.guid() });

export function registerMembership(app: FastifyInstance, deps: AccountDeps): void {
  const { database, auth, keyed, membershipOffer: offer } = deps;

  const read = async (tx: ShopTransaction, shopId: string): Promise<Membership> => {
    const shop = await readMembershipShop(tx, shopId);
    if (!shop) throw new Error('ไม่พบร้านของเจ้าของที่ล็อกอิน');
    const [latest] = await readNotices(tx, 'shop_id = $1 ORDER BY created_at DESC, id LIMIT 1', [
      shopId,
    ]);
    const payments = await readPayments(tx, shopId);
    // ทีมงานพบเงินทีหลังแล้วบันทึกเอง ไม่ต้องบอกร้านว่าไม่พบเงินอีก
    const isSettled = payments.some(
      ({ method, voidedAt, recordedAt }) =>
        method !== 'free' && !voidedAt && latest && recordedAt > latest.createdAt,
    );
    const isShown = latest?.status === 'pending' || (latest?.status === 'rejected' && !isSettled);
    return membershipSchema.parse({
      entitlement: describeEntitlement(shop),
      offer: offer && {
        promptpayId: offer.promptpayId,
        payeeName: offer.payeeName,
        plans: PLANS.map((plan) => ({
          plan,
          amountSatang: offer.amounts[plan],
          paidUntil: nextPeriod(shop, new Date(), { months: MEMBERSHIP_PLAN_MONTHS[plan] }).to,
        })),
      },
      notice: isShown ? latest : null,
      payments,
    });
  };

  app.get('/v1/shop/membership', { config: { access: 'owner' } }, (request) => {
    const { shopId } = ownerOf(request);
    return database.withShop(shopId, (tx) => read(tx, shopId));
  });

  app.post('/v1/shop/membership/notices', { config: { access: 'owner' } }, async (request) => {
    const notice = parse(createMembershipNoticeSchema, request.body);
    const { shopId, staffId } = ownerOf(request);
    // ส่งซ้ำหลังไม่ได้รับคำตอบต้องสำเร็จ แม้ราคาเพิ่งเปลี่ยนหรือแจ้งครบเพดานแล้ว
    const sent = await database.withShop(shopId, async (tx) => {
      const [existing] = await readNotices(tx, 'shop_id = $1 AND id = $2', [shopId, notice.id]);
      return existing && read(tx, shopId);
    });
    if (sent) return sent;
    requirePaidAt(notice.transferredAt);
    const limit = {
      bucket: keyed('membership-notice', shopId),
      max: MAX_NOTICES_PER_DAY,
      seconds: DAY_SECONDS,
    };
    if (!(await auth.withAuth((tx) => hit(tx, limit)))) {
      throw new AppError(429, 'notice_limit', 'แจ้งโอนบ่อยเกินไป กรุณาลองใหม่ภายหลัง');
    }
    return database.withShop(shopId, async (tx) => {
      if (!offer || offer.amounts[notice.plan] !== notice.amountSatang) {
        throw new AppError(
          409,
          'price_changed',
          'ราคาเปลี่ยนแล้ว กรุณาเปิดหน้านี้ใหม่ ถ้าโอนไปแล้วให้ติดต่อทีมงาน',
        );
      }
      await tx.query(
        `INSERT INTO pos.subscription_notices
           (shop_id, id, plan, amount_satang, payer_name, transferred_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
        [
          shopId,
          notice.id,
          notice.plan,
          notice.amountSatang,
          notice.payerName,
          notice.transferredAt,
          staffId,
        ],
      );
      const [saved] = await readNotices(tx, 'shop_id = $1 AND id = $2', [shopId, notice.id]);
      if (!saved) {
        throw new AppError(409, 'notice_pending', 'มีรายการที่รอทีมงานตรวจอยู่แล้ว ไม่ต้องแจ้งซ้ำ');
      }
      return read(tx, shopId);
    });
  });

  app.post(
    '/v1/shop/membership/notices/:id/cancel',
    { config: { access: 'owner' } },
    async (request) => {
      const { id } = parse(idParams, request.params);
      const { shopId } = ownerOf(request);
      return database.withShop(shopId, async (tx) => {
        await tx.query(
          `UPDATE pos.subscription_notices SET cancelled_at = now()
           WHERE shop_id = $1 AND id = $2 AND ${OPEN_NOTICE}`,
          [shopId, id],
        );
        const [notice] = await readNotices(tx, 'shop_id = $1 AND id = $2', [shopId, id]);
        if (!notice) throw new AppError(404, 'not_found', 'ไม่พบรายการนี้');
        if (notice.status !== 'cancelled') {
          throw new AppError(409, 'notice_closed', 'ทีมงานตรวจรายการนี้แล้ว');
        }
        return read(tx, shopId);
      });
    },
  );
}
