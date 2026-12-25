import {
  addDays,
  createMembershipNoticeSchema,
  type Entitlement,
  MEMBERSHIP_PLAN_MONTHS,
  type Membership,
  type MembershipLength,
  type MembershipNotice,
  membershipPeriod,
  membershipState,
  type OperatorShopDetail,
  recordMembershipPaymentSchema,
} from '@pos/core';

type Reply = { status?: number; json: unknown };
type Payment = OperatorShopDetail['payments'][number] & { previous: string };

const OPERATOR = '+66812345678';
const refuse = (status: number, code: string, message: string): Reply => ({
  status,
  json: { code, message, requestId: 'req-1' },
});

/** ค่าสมาชิกของร้านเดียวในความจำ กฎของเซิร์ฟเวอร์ตัวจริงทดสอบใน tests/image/membership.test.ts */
export class FakeMembership {
  /** เบอร์ที่เข้าใช้เป็นทีมงาน */
  isOperator = false;
  readonly today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
  entitlement: Entitlement & { plan: string } = {
    plan: 'trial',
    paidUntil: addDays(this.today, 5),
    graceDays: 7,
  };
  offer: { promptpayId: string; payeeName: string; month: number; year: number } | null = {
    promptpayId: '0812345678',
    payeeName: 'ผู้รับเงินสมมติ',
    month: 12_300,
    year: 123_400,
  };
  notices: MembershipNotice[] = [];
  payments: Payment[] = [];
  private readonly shopId: string;
  private readonly shopName: () => string;

  constructor(shopId: string, shopName: () => string) {
    this.shopId = shopId;
    this.shopName = shopName;
  }

  private period(paidAt: string, length: MembershipLength) {
    const paidOn = new Date(Date.parse(paidAt) + 7 * 3_600_000).toISOString().slice(0, 10);
    return membershipPeriod({ entitlement: this.entitlement, paidOn, length });
  }

  private view(): Membership {
    const { entitlement, offer, today } = this;
    const latest = this.notices.at(-1);
    const now = new Date().toISOString();
    const plan = (name: 'month' | 'year', amountSatang: number) => ({
      plan: name,
      amountSatang,
      paidUntil: this.period(now, { months: MEMBERSHIP_PLAN_MONTHS[name] }).to,
    });
    return {
      entitlement: { ...entitlement, ...membershipState(entitlement, today) },
      offer: offer && {
        promptpayId: offer.promptpayId,
        payeeName: offer.payeeName,
        plans: [plan('month', offer.month), plan('year', offer.year)],
      },
      notice: latest && ['pending', 'rejected'].includes(latest.status) ? latest : null,
      payments: this.payments,
    };
  }

  private detail(): OperatorShopDetail {
    return {
      id: this.shopId,
      name: this.shopName(),
      entitlement: this.view().entitlement,
      notices: this.notices
        .filter(({ status }) => status === 'pending')
        .map((notice) => ({
          ...notice,
          paidUntilIfConfirmed: this.period(notice.transferredAt, {
            months: MEMBERSHIP_PLAN_MONTHS[notice.plan],
          }).to,
        })),
      payments: this.payments,
    };
  }

  private pay(
    payment: Pick<Payment, 'id' | 'plan' | 'method' | 'amountSatang' | 'paidAt' | 'note'>,
    length: MembershipLength,
  ) {
    const { from, to } = this.period(payment.paidAt, length);
    this.payments = [
      {
        ...payment,
        periodFrom: from,
        periodTo: to,
        recordedAt: new Date().toISOString(),
        recordedBy: OPERATOR,
        voidedAt: null,
        voidedBy: null,
        voidReason: null,
        previous: this.entitlement.paidUntil,
      },
      ...this.payments,
    ];
    this.entitlement = { ...this.entitlement, plan: payment.plan, paidUntil: to };
  }

  /** `null` คือไม่ใช่เส้นทางของค่าสมาชิก */
  handle(path: string, query: URLSearchParams, body: Record<string, unknown>): Reply | null {
    if (path.includes(' /v1/shop/membership')) return this.handleOwner(path, body);
    if (!path.includes(' /v1/operator/')) return null;
    if (!this.isOperator) return refuse(403, 'operator_required', 'ส่วนนี้สำหรับทีมงาน');
    if (path === 'GET /v1/operator/memberships') {
      const { notices, payments: _, ...shop } = this.detail();
      const search = query.get('search') ?? '';
      return {
        json: {
          notices: notices.map((notice) => ({ ...notice, shop })),
          shops: shop.name.includes(search) ? [shop] : [],
        },
      };
    }
    return this.handleOperator(path, body);
  }

  private handleOwner(path: string, body: Record<string, unknown>): Reply {
    if (path === 'POST /v1/shop/membership/notices') {
      const { transferredAt, ...notice } = createMembershipNoticeSchema.parse(body);
      if (!this.notices.some(({ id }) => id === notice.id)) {
        const createdAt = new Date().toISOString();
        this.notices.push({
          ...notice,
          transferredAt,
          createdAt,
          status: 'pending',
          rejectReason: null,
        });
      }
    }
    if (path.endsWith('/cancel')) {
      const notice = this.notices.at(-1);
      if (notice?.status !== 'pending') {
        return refuse(409, 'notice_closed', 'ทีมงานตรวจรายการนี้แล้ว');
      }
      notice.status = 'cancelled';
    }
    return { json: this.view() };
  }

  private handleOperator(path: string, body: Record<string, unknown>): Reply {
    const notice = this.notices.at(-1);
    if (/\/(confirm|reject)$/.test(path)) {
      if (notice?.status !== 'pending') {
        return refuse(409, 'notice_closed', 'ร้านยกเลิกรายการนี้แล้ว');
      }
      if (path.endsWith('/confirm')) {
        const { id, plan, amountSatang, transferredAt: paidAt } = notice;
        notice.status = 'confirmed';
        this.pay(
          { id, plan, method: 'transfer', amountSatang, paidAt, note: null },
          { months: MEMBERSHIP_PLAN_MONTHS[plan] },
        );
      } else {
        notice.status = 'rejected';
        notice.rejectReason = String(body.reason);
      }
    } else if (path.endsWith('/payments')) {
      const input = recordMembershipPaymentSchema.parse(body);
      const { id, method, note } = input;
      if (input.method === 'free') {
        const paidAt = new Date().toISOString();
        this.pay({ id, plan: 'free', method, amountSatang: 0, paidAt, note }, { days: input.days });
      } else {
        const { plan, amountSatang, paidAt } = input;
        this.pay(
          { id, plan, method, amountSatang, paidAt, note },
          { months: MEMBERSHIP_PLAN_MONTHS[plan] },
        );
      }
    } else if (path.endsWith('/void')) {
      const payment = this.payments.find(({ voidedAt }) => !voidedAt);
      if (!payment || !path.includes(payment.id)) {
        return refuse(409, 'not_latest', 'ยกเลิกได้เฉพาะรายการล่าสุด');
      }
      payment.voidedAt = new Date().toISOString();
      payment.voidedBy = OPERATOR;
      payment.voidReason = String(body.reason);
      this.entitlement.paidUntil = payment.previous;
    }
    return { json: this.detail() };
  }
}
