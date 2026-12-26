import { quarantinePageSchema } from '@pos/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, formatBaht, Notice } from '../platform/index.ts';
import { countText, QuarantinePage, type QuarantineTotals } from '../sync/index.ts';
import styles from './account.module.css';
import { api } from './api.ts';
import { useOwnerConnection } from './owner-connection.ts';

const REFRESH_MS = 5 * 60_000;

type QuarantineTabProps = { onEnded: () => void; onTotals: (totals: QuarantineTotals) => void };

export function QuarantineTab({ onEnded, onTotals }: QuarantineTabProps) {
  return <QuarantinePage connection={useOwnerConnection(onEnded)} onTotals={onTotals} />;
}

/**
 * ยอดรวมที่ต้องตรวจสำหรับเมนูและแถบแจ้ง ถามตอนเปิด ตอนกลับมาที่แอป และทุก 5 นาที
 * `null` คือยังไม่รู้ ถามไม่สำเร็จจึงคงค่าเดิมไว้ ไม่บอกว่าไม่มี
 */
export function useQuarantineTotals(online: boolean) {
  const [totals, setTotals] = useState<QuarantineTotals | null>(null);
  /** คำตอบที่ถามไว้ก่อนได้ค่าล่าสุดเป็นของเก่า เช่น เจ้าของเพิ่งกดรับบิล */
  const latest = useRef(0);
  const report = useCallback((next: QuarantineTotals) => {
    latest.current += 1;
    setTotals(next);
  }, []);
  useEffect(() => {
    if (!online) return;
    const load = async () => {
      if (document.visibilityState !== 'visible') return;
      latest.current += 1;
      const mine = latest.current;
      // หน้าที่เปิดอยู่บอกปัญหาการเชื่อมต่อเอง
      const page = await api
        .request(quarantinePageSchema, 'GET', '/v1/sync/quarantine')
        .catch(() => null);
      if (page && mine === latest.current) setTotals(page);
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    window.addEventListener('online', load);
    document.addEventListener('visibilitychange', load);
    return () => {
      latest.current += 1;
      clearInterval(timer);
      window.removeEventListener('online', load);
      document.removeEventListener('visibilitychange', load);
    };
  }, [online]);
  return { totals, report };
}

type QuarantineReminderProps = { totals: QuarantineTotals; onOpen: () => void };

/** เตือนในทุกหน้าของเจ้าของจนกว่าจะตรวจครบ */
export function QuarantineReminder({ totals, onOpen }: QuarantineReminderProps) {
  const { billCount, otherCount, totalSatang } = totals;
  if (billCount + otherCount === 0) return null;
  return (
    <section className={styles.reminder} aria-label="เตือนบิลที่ต้องตรวจ">
      <Notice>
        {billCount > 0 ? (
          <>
            <strong>มีบิลที่ต้องตรวจ {countText(totals)}</strong> รวม {formatBaht(totalSatang)} บาท
            ยังไม่นับในยอดขาย
          </>
        ) : (
          <strong>มีรายการที่ต้องตรวจ {countText(totals)}</strong>
        )}
      </Notice>
      <Button size="small" onClick={onOpen}>
        ไปตรวจ
      </Button>
    </section>
  );
}
