import { MEMBERSHIP_WARNING_DAYS, type Membership } from '@pos/core';
import { useEffect, useState } from 'react';
import { Button, Notice } from '../platform/index.ts';
import { useMembership } from '../sync/index.ts';
import styles from './account.module.css';
import { api } from './api.ts';
import { entitlementText } from './membership-text.ts';
import { useDeviceDatabase } from './use-device-database.ts';

/** วันหมดอายุที่เครื่องขายจำไว้ ใช้ตอนถามเซิร์ฟเวอร์ไม่ได้ ไม่แสดงถ้าเครื่องไม่รู้ */
export function KnownMembership() {
  const { database } = useDeviceDatabase();
  const membership = useMembership(database);
  if (!membership) return null;
  const { title, detail, isEnded } = entitlementText(membership);
  return (
    <Notice tone={isEnded ? 'error' : 'info'} icon={isEnded ? 'warning' : 'ok'}>
      <strong>{title}</strong>
      <br />
      {detail} (เท่าที่เครื่องนี้รู้ อาจยังไม่รวมการต่ออายุล่าสุด)
    </Notice>
  );
}

/** หน้าค่าสมาชิกของเจ้าของที่เข้าด้วย PIN ตอนไม่มีเน็ต */
export function OfflineMembershipPage({ onSignIn }: { onSignIn: () => void }) {
  return (
    <>
      <h1>ค่าสมาชิก</h1>
      <KnownMembership />
      <Notice icon="cloud">ต่อเน็ตแล้วใส่ PIN อีกครั้ง เพื่อจ่ายค่าสมาชิกหรือดูการจ่ายที่ผ่านมา</Notice>
      <Button variant="next" onClick={onSignIn}>
        ใส่ PIN อีกครั้ง
      </Button>
    </>
  );
}

/** เตือนเจ้าของในหน้าอื่นนอกจากหน้าขาย ซึ่งมีแถบของตัวเอง ถามไม่ได้ก็ไม่ต้องบอก */
export function RenewReminder({ onRenew }: { onRenew: () => void }) {
  const [membership, setMembership] = useState<Membership | null>(null);
  useEffect(() => {
    let isCurrent = true;
    api
      .membership()
      .then((latest) => isCurrent && setMembership(latest))
      .catch(() => {});
    return () => {
      isCurrent = false;
    };
  }, []);
  const { entitlement, notice } = membership ?? {};
  // แจ้งโอนแล้วเหลือแค่รอทีมงานตรวจ
  if (!entitlement || notice?.status === 'pending') return null;
  if (entitlement.daysLeft > MEMBERSHIP_WARNING_DAYS) return null;
  const { title, detail, isEnded } = entitlementText(entitlement);
  return (
    <section className={styles.reminder} aria-label="เตือนค่าสมาชิก">
      <Notice tone={isEnded ? 'error' : 'info'}>
        <strong>ค่าสมาชิก: {title}</strong> {detail}
      </Notice>
      <Button size="small" onClick={onRenew}>
        ต่ออายุ
      </Button>
    </section>
  );
}
