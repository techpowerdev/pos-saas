import { type ReactNode, useId, useLayoutEffect, useRef } from 'react';
import { IconButton } from './button.tsx';
import styles from './dialog.module.css';
import { ignoreRepeatTap } from './repeat-tap.ts';

type DialogProps = {
  title: string;
  /** ใช้เมื่อข้างหลังมีปุ่มที่แตะแล้วเปลี่ยนยอดเงิน การแตะปุ่มปิดหน้าต่างซ้ำเร็ว ๆ จะไม่ไปโดน */
  guardBehind?: boolean;
  /** ไม่มีคือปิดเองไม่ได้ ต้องเลือกปุ่มข้างใน */
  onClose?: () => void;
  children: ReactNode;
};

/** หน้าต่างซ้อน แสดงเมื่อถูกวางในหน้า และหายเมื่อเอาออก แตะพื้นหลังไม่ปิด กันงานหายเพราะมือโดน */
export function Dialog({ title, guardBehind = false, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const lastTap = useRef<MouseEvent | null>(null);
  const titleId = useId();

  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    // ต้องสั่งปิดก่อนเอาออก เบราว์เซอร์จึงคืนโฟกัสให้ปุ่มที่เปิด
    return () => {
      dialog?.close();
      if (lastTap.current) ignoreRepeatTap(lastTap.current);
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      onClickCapture={({ nativeEvent }) => {
        lastTap.current = guardBehind && nativeEvent.detail > 0 ? nativeEvent : null;
      }}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose?.();
      }}
      onClose={(event) => {
        // Chrome ปิดเองได้ถ้ากด Esc ซ้ำ ส่วนการเปิดใหม่ใน StrictMode ทิ้ง event ไว้ทั้งที่ยังเปิดอยู่
        if (event.target !== event.currentTarget || event.currentTarget.open) return;
        if (onClose) onClose();
        else event.currentTarget.showModal();
      }}
    >
      <div className={styles.body}>
        <header className={styles.header}>
          <h2 id={titleId}>{title}</h2>
          {onClose && (
            <IconButton icon="close" label="ปิด" variant="plain" size="small" onClick={onClose} />
          )}
        </header>
        {children}
      </div>
    </dialog>
  );
}
