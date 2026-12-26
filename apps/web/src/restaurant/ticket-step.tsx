import { tableLabel } from '@pos/core';
import { type ReactNode, useEffect, useRef } from 'react';
import { Button, Icon } from '../platform/index.ts';
import styles from './tables.module.css';

export type StepProps = {
  tableName: string;
  /** ยอดของโต๊ะที่จัดรูปแบบแล้ว */
  total: string;
  isBusy: boolean;
  onBack: () => void;
};

type TicketStepProps = StepProps & {
  heading: string;
  detail: string;
  /** หน้านี้ขึ้นมาแทนรายการของโต๊ะ โปรแกรมอ่านจอจึงต้องย้ายมาที่หัวข้อ */
  isStep?: boolean;
  /** ปุ่มกลับบนมือถือ */
  backLabel?: string;
  children: ReactNode;
  actions: ReactNode;
};

/** สิ่งที่ต้องรู้หรือยืนยันก่อนทำต่อ ขึ้นแทนรายการของโต๊ะ */
export function TicketStep(props: TicketStepProps) {
  const { tableName, heading, detail, isStep = false, isBusy, onBack } = props;
  const { backLabel = 'ทุกโต๊ะ', children, actions } = props;
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (isStep) title.current?.focus();
  }, [isStep]);
  return (
    <section className={`${styles.detailPane} ${styles.step}`} aria-label={tableLabel(tableName)}>
      <div className={styles.phoneOnly}>
        <Button size="small" disabled={isBusy} onClick={onBack}>
          <Icon name="back" size={20} />
          {backLabel}
        </Button>
      </div>
      <header>
        <h1 ref={title} tabIndex={-1}>
          {heading}
        </h1>
        <p className={styles.detail}>{detail}</p>
      </header>
      <div className={styles.stepBody}>{children}</div>
      <footer className={styles.detailFoot}>{actions}</footer>
    </section>
  );
}
