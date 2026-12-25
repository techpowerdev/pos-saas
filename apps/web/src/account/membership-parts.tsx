import { type Membership, membershipPlanSchema } from '@pos/core';
import type { ReactNode } from 'react';
import { ChoiceGroup, dateText, formatBaht, IconButton } from '../platform/index.ts';
import styles from './membership.module.css';
import { momentText, PLAN_NAMES, paymentText } from './membership-text.ts';

export function PageHeading({ children, onBack }: { children: string; onBack: () => void }) {
  return (
    <header className={styles.heading}>
      <IconButton icon="back" label="ย้อนกลับ" onClick={onBack} />
      <h1>{children}</h1>
    </header>
  );
}

export function Facts({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className={styles.facts}>
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export type Plan = keyof typeof PLAN_NAMES;
type PlanChoiceProps = {
  value: Plan;
  onChange: (plan: Plan) => void;
  /** ใส่เมื่อต้องบอกราคาและวันหมดอายุของแต่ละระยะ */
  prices?: NonNullable<Membership['offer']>['plans'];
};

export function PlanChoice({ value, onChange, prices }: PlanChoiceProps) {
  const options = membershipPlanSchema.options.map((plan) => {
    const price = prices?.find((item) => item.plan === plan);
    if (!price) return { value: plan, label: PLAN_NAMES[plan] };
    return {
      value: plan,
      label: (
        <span className={styles.plan}>
          <span>{PLAN_NAMES[plan]}</span>
          <strong>{formatBaht(price.amountSatang)} บาท</strong>
          <span>ถึง {dateText(price.paidUntil)}</span>
        </span>
      ),
    };
  });
  return <ChoiceGroup label="ต่ออายุ" options={options} value={value} onChange={onChange} />;
}

type Payment = Membership['payments'][number];
type PaymentRowProps = { payment: Payment; children?: ReactNode; action?: ReactNode };

/** การจ่ายหนึ่งรายการ `children` คือรายละเอียดที่เห็นเฉพาะทีมงาน */
export function PaymentRow({ payment, children, action }: PaymentRowProps) {
  const { voidedAt, voidReason } = payment;
  return (
    <li>
      <span className={styles.row}>
        <strong>{paymentText(payment)}</strong>
        <span>จ่ายเมื่อ {momentText(payment.paidAt)}</span>
        <span>
          ใช้ได้ {dateText(payment.periodFrom)} ถึง {dateText(payment.periodTo)}
        </span>
        {children}
        {voidedAt && (
          <span data-ended="">
            ยกเลิกแล้วเมื่อ {momentText(voidedAt)} เพราะ {voidReason}
          </span>
        )}
      </span>
      <span className={styles.amount} data-voided={voidedAt ? '' : undefined}>
        {formatBaht(payment.amountSatang)}
      </span>
      {action}
    </li>
  );
}
