import { MEMBERSHIP_WARNING_DAYS } from '@pos/core';
import { type ReactNode, useEffect, useState } from 'react';
import { Button, Card, dateText, Notice } from '../platform/index.ts';
import { type DeviceMembership, syncNow } from '../sync/index.ts';
import type { Seller } from './discount.ts';
import styles from './sale.module.css';

type MembershipNoticeProps = {
  membership: DeviceMembership;
  role: Seller['role'];
  onRenew: () => void;
};

/** เหนือหน้าขาย ก่อนหมดอายุบอกเฉพาะเจ้าของ หลังจากนั้นบอกทุกคน */
export function MembershipNotice({ membership, role, onRenew }: MembershipNoticeProps) {
  const { status, plan, daysLeft, paidUntil, lastSaleDate } = membership;
  const isOwner = role === 'owner';
  if (status === 'active' && (!isOwner || daysLeft > MEMBERSHIP_WARNING_DAYS)) return null;
  const askOwner = 'ให้เจ้าของร้านต่ออายุที่เมนู ค่าสมาชิก';
  return (
    <section className={`${styles.offline} ${styles.membership}`} aria-label="ค่าสมาชิก">
      <Notice tone={status === 'blocked' ? 'error' : 'info'}>
        {status === 'active' && (
          <>
            <strong>
              {plan === 'trial' ? 'ทดลองใช้ได้ถึง' : 'ค่าสมาชิกใช้ได้ถึง'} {dateText(paidUntil)}
            </strong>{' '}
            {daysLeft === 0 ? 'วันนี้เป็นวันสุดท้าย' : `เหลืออีก ${daysLeft} วัน`}
          </>
        )}
        {status === 'grace' && (
          <>
            <strong>ค่าสมาชิกหมดอายุแล้ว</strong> ขายต่อได้ถึง {dateText(lastSaleDate)}
            {!isOwner && ` ${askOwner}`}
          </>
        )}
        {status === 'blocked' && (
          <>
            <strong>ค่าสมาชิกหมดอายุแล้ว</strong> ปิดบิลนี้ได้ แต่เปิดบิลใหม่ไม่ได้
            {isOwner ? 'จนกว่าจะต่ออายุ' : ` ${askOwner}`}
          </>
        )}
      </Notice>
      {isOwner && (
        <Button size="small" onClick={onRenew}>
          ต่ออายุ
        </Button>
      )}
    </section>
  );
}

const CHECK_FAILED = {
  offline: 'ยังต่อเซิร์ฟเวอร์ไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่',
  'not-renewed': 'ยังไม่พบการต่ออายุ ถ้าแจ้งโอนแล้ว ให้รอทีมงานตรวจเงินเข้าก่อน',
};

type MembershipLockProps = MembershipNoticeProps & {
  /** บิลที่พักไว้ก่อนหยุดยังเรียกมาปิดหรือลบได้ */
  children?: ReactNode;
};

/** แทนหน้าขายเมื่อเลยช่วงผ่อนผันและไม่มีบิลที่ทำค้าง ต่ออายุแล้วข้อมูลในเครื่องเปลี่ยน หน้านี้จึงหายเอง */
export function MembershipLock({ membership, role, onRenew, children }: MembershipLockProps) {
  const { paidUntil, graceDays } = membership;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<keyof typeof CHECK_FAILED | null>(null);
  // ร้านอาจต่ออายุแล้ว หรือนาฬิกาเครื่องเพิ่งถูกตั้งผิด จึงถามเซิร์ฟเวอร์ให้เองหนึ่งครั้ง
  useEffect(() => {
    void syncNow();
  }, []);
  const check = async () => {
    setBusy(true);
    setFailure((await syncNow()) ? 'not-renewed' : 'offline');
    setBusy(false);
  };
  return (
    <div className={styles.message}>
      <Card>
        <div className={styles.lock}>
          <h1>เปิดบิลใหม่ไม่ได้</h1>
          <p>
            ค่าสมาชิกหมดเมื่อ {dateText(paidUntil)}
            {graceDays > 0 && ` และครบช่วงขายต่อ ${graceDays} วันแล้ว`}{' '}
            {role === 'owner'
              ? 'ต่ออายุที่เมนู ค่าสมาชิก แล้วขายต่อได้ทันที'
              : 'ให้เจ้าของร้านใส่ PIN แล้วต่ออายุที่เมนู ค่าสมาชิก'}
          </p>
          <Notice icon="ok">บิล สต๊อก และข้อมูลเดิมอยู่ครบ บิลที่ยังไม่ส่งจะส่งให้ตามปกติ</Notice>
          {failure && !busy && <Notice tone="error">{CHECK_FAILED[failure]}</Notice>}
          <Button variant="next" onClick={onRenew}>
            {role === 'owner' ? 'ต่ออายุ' : 'ให้เจ้าของต่ออายุ'}
          </Button>
          <Button disabled={busy} onClick={check}>
            {busy ? 'กำลังตรวจ' : 'ต่ออายุแล้ว ตรวจอีกครั้ง'}
          </Button>
          {children}
        </div>
      </Card>
    </div>
  );
}
