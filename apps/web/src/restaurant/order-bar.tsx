import type { ReactNode } from 'react';
import styles from './tables.module.css';

type OrderBarProps = {
  title: string;
  detail: string;
  /** ป้ายรอส่ง แทนป้ายบนหัวร้านที่ซ่อนอยู่ */
  syncPill: ReactNode;
};

/** แถบเดียวบนสุดของหน้ามือเดียว แทนหัวร้านและแท็บ */
export const OrderBar = ({ title, detail, syncPill }: OrderBarProps) => (
  <header className={styles.orderBar}>
    <div>
      <h1>{title}</h1>
      <span className={styles.detail}>{detail}</span>
    </div>
    {syncPill}
  </header>
);
