import type { ReactNode } from 'react';
import { Icon, type IconName } from './icon.tsx';
import { ignoreRepeatTap } from './repeat-tap.ts';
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
            <button
              type="button"
              className={styles.undo}
              onClick={({ nativeEvent }) => {
                // ข้อความหายแล้วปุ่มอื่นอาจขึ้นมาแทนตรงนี้
                ignoreRepeatTap(nativeEvent);
                onUndo();
              }}
            >
              ย้อนกลับ
            </button>
          )}
        </div>
      )}
    </div>
  );
}

type SyncStatusProps = {
  /** เบราว์เซอร์บอกว่าไม่มีเน็ต ถ้าบอกว่ามีก็ยังไม่แน่ว่าใช้ได้ จึงไม่ขึ้นคำว่าออนไลน์ */
  isOffline: boolean;
  waiting: number;
  /** งานที่เซิร์ฟเวอร์ทำหาย จึงกำลังส่งซ้ำ */
  resending?: number;
  needsAttention: boolean;
  onClick: () => void;
};

/** ป้ายสถานะการส่งข้อมูล ต้องอยู่ทุกหน้าหลัก แตะเพื่อดูรายละเอียด */
export function SyncStatus(props: SyncStatusProps) {
  const { isOffline, waiting, resending = 0, needsAttention, onClick } = props;
  const label = resending > 0 ? 'ส่งบิลเดิมซ้ำ' : 'รอส่ง';
  const sent = waiting > 0 ? `${label} ${waiting.toLocaleString('en')} รายการ` : 'ส่งครบแล้ว';
  return (
    <button
      type="button"
      className={styles.sync}
      data-waiting={isOffline || waiting > 0 ? '' : undefined}
      data-attention={needsAttention ? '' : undefined}
      onClick={onClick}
    >
      <Icon name={needsAttention ? 'warning' : 'cloud'} size={22} />
      <span>
        {isOffline && 'ออฟไลน์ '}
        {sent}
        {needsAttention && ' ต้องดูแล'}
      </span>
    </button>
  );
}
