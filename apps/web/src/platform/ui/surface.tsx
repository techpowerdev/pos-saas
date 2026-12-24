import type { ReactNode } from 'react';
import { Icon, type IconName } from './icon.tsx';
import styles from './surface.module.css';

export function Card({ children }: { children: ReactNode }) {
  return <section className={styles.card}>{children}</section>;
}

type NoticeProps = {
  /** error ต้องบอกว่าเกิดอะไร ข้อมูลปลอดภัยไหม และต้องทำอะไรต่อ */
  tone?: 'info' | 'error';
  icon?: IconName;
  children: ReactNode;
};

export function Notice({ tone = 'info', icon = 'warning', children }: NoticeProps) {
  return (
    <div className={styles.notice} data-tone={tone} role={tone === 'error' ? 'alert' : undefined}>
      <Icon name={icon} />
      <div className={styles.noticeBody}>{children}</div>
    </div>
  );
}

type SnackbarProps = {
  /** null คือไม่มีข้อความ ให้วางไว้ในหน้าตลอด โปรแกรมอ่านจอจึงอ่านข้อความใหม่ได้ */
  message: string | null;
  onUndo?: (() => void) | undefined;
};

/** แจ้งสิ่งที่เพิ่งทำและย้อนกลับได้ หน้าที่ใช้เป็นคนเอาข้อความออก */
export function Snackbar({ message, onUndo }: SnackbarProps) {
  return (
    <div role="status">
      {message !== null && (
        <div className={styles.snackbar}>
          <span className={styles.snackbarText}>{message}</span>
          {onUndo && (
            <button type="button" className={styles.undo} onClick={onUndo}>
              ย้อนกลับ
            </button>
          )}
        </div>
      )}
    </div>
  );
}

type SyncStatusProps = { online: boolean; waiting: number; onClick: () => void };

function syncText(online: boolean, waiting: number): string {
  if (waiting > 0) return `${online ? 'ออนไลน์' : 'ออฟไลน์'} รอส่ง ${waiting} บิล`;
  return online ? 'ออนไลน์ ส่งครบแล้ว' : 'ออฟไลน์ ส่งครบแล้ว';
}

/** ป้ายสถานะการส่งข้อมูล ต้องอยู่ทุกหน้าหลัก แตะเพื่อดูบิลที่รอส่ง */
export function SyncStatus({ online, waiting, onClick }: SyncStatusProps) {
  return (
    <button
      type="button"
      className={styles.sync}
      data-waiting={!online || waiting > 0 ? '' : undefined}
      onClick={onClick}
    >
      <Icon name="cloud" size={22} />
      {syncText(online, waiting)}
    </button>
  );
}
