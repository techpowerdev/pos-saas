import { useState } from 'react';
import { Button, Notice } from '../platform/index.ts';
import type { SyncStatus } from '../sync/index.ts';
import styles from './sale.module.css';

/** บอกคนขายว่ามีรายการที่ระบบตรวจไม่ผ่าน รับทราบแล้วซ่อนจนกว่าจะมีเพิ่ม */
export function QuarantineNotice({ status: { quarantined } }: { status: SyncStatus }) {
  const [seen, setSeen] = useState(0);
  // เจ้าของจัดการไปแล้วบางส่วน รายการใหม่หลังจากนี้ต้องแจ้งอีก
  if (quarantined < seen) setSeen(quarantined);
  if (quarantined <= seen) return null;
  return (
    <section className={styles.offline} aria-label="รายการที่ระบบตรวจไม่ผ่าน">
      <Notice>
        <strong>มี {quarantined.toLocaleString('en')} รายการที่ระบบตรวจไม่ผ่าน</strong> ถึงระบบแล้ว
        ไม่ต้องขายซ้ำ ให้เจ้าของเปิดดูที่เมนูบิลที่ต้องตรวจ
      </Notice>
      <Button size="small" onClick={() => setSeen(quarantined)}>
        รับทราบ
      </Button>
    </section>
  );
}
