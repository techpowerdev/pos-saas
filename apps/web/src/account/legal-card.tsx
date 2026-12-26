import type { ShopLegal } from '@pos/core';
import { useEffect, useState } from 'react';
import { Button, Card, Notice } from '../platform/index.ts';
import styles from './account.module.css';
import { api } from './api.ts';
import { LegalLinks } from './legal-document.tsx';
import { momentText } from './membership-text.ts';
import { useOwnerTask } from './owner-task.tsx';

/** ข้อความฉบับที่ร้านยอมรับจริง แม้มีฉบับใหม่กว่าแล้ว */
export function LegalCard({ onEnded }: { onEnded: () => void }) {
  const [accepted, setAccepted] = useState<ShopLegal['accepted']>(null);
  const { error, run, confirm } = useOwnerTask(onEnded);
  const load = () => run(async () => setAccepted((await api.shopLegal()).accepted));
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    load();
  }, []);

  return (
    <>
      {(accepted || error) && (
        <Card>
          <h2>ข้อตกลงที่ยอมรับ</h2>
          {accepted && (
            <>
              <p className={styles.detail}>
                ฉบับที่ {accepted.edition} ยอมรับเมื่อ {momentText(accepted.acceptedAt)}
              </p>
              <LegalLinks edition={accepted} />
            </>
          )}
          {error && (
            <>
              <Notice tone="error">{error}</Notice>
              <Button onClick={load}>ลองใหม่</Button>
            </>
          )}
        </Card>
      )}
      {confirm}
    </>
  );
}
