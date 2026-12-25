import type { ComponentProps, MouseEvent, ReactNode } from 'react';
import styles from './button.module.css';
import { Icon, type IconName } from './icon.tsx';

type BaseProps = Omit<ComponentProps<'button'>, 'aria-disabled' | 'className' | 'style'>;

/**
 * ใช้ aria-disabled แทน disabled เพื่อให้โปรแกรมอ่านจอยังหาปุ่มเจอ
 * จึงต้องกันการกดเอง รวมถึงการส่งฟอร์มด้วย Enter ซึ่งเบราว์เซอร์ส่งเป็น click ที่ปุ่ม submit
 */
function pressable({ disabled, onClick }: Pick<BaseProps, 'disabled' | 'onClick'>) {
  return {
    'aria-disabled': disabled ? true : undefined,
    onClick: disabled
      ? (event: MouseEvent<HTMLButtonElement>) => {
          event.preventDefault();
          event.stopPropagation();
        }
      : onClick,
  };
}

type ButtonProps = BaseProps & {
  /** next คือปุ่มเหลือง ใช้ได้ปุ่มเดียวต่อหน้า และเป็นขั้นตอนถัดไปเสมอ ส่วน commit-danger ใช้แทนเมื่อขั้นตอนนั้นย้อนไม่ได้ เช่น คืนเงิน */
  variant?: 'next' | 'secondary' | 'danger' | 'commit-danger' | 'plain';
  size?: 'regular' | 'small';
};

export function Button({
  variant = 'secondary',
  size = 'regular',
  type = 'button',
  disabled,
  onClick,
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      {...pressable({ disabled, onClick })}
      type={type}
      className={styles.button}
      data-variant={variant}
      data-size={size}
    />
  );
}

type IconButtonProps = Omit<BaseProps, 'children' | 'aria-label'> & {
  icon: IconName;
  /** ชื่อปุ่มสำหรับโปรแกรมอ่านจอ */
  label: string;
  variant?: 'secondary' | 'plain';
  size?: 'large' | 'regular' | 'small';
  tone?: 'bad' | undefined;
};

export function IconButton({
  icon,
  label,
  variant = 'secondary',
  size = 'regular',
  tone,
  type = 'button',
  disabled,
  onClick,
  ...rest
}: IconButtonProps) {
  return (
    <button
      {...rest}
      {...pressable({ disabled, onClick })}
      type={type}
      className={`${styles.button} ${styles.iconButton}`}
      aria-label={label}
      data-variant={variant}
      data-size={size}
      data-tone={tone}
    >
      <Icon name={icon} />
    </button>
  );
}

type ChoiceButtonProps = {
  selected: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
};

/** ตัวเลือกที่เลือกได้หลายอัน เช่น ท็อปปิง ถ้าเลือกได้อันเดียวให้ใช้ ChoiceGroup */
export function ChoiceButton({ selected, disabled = false, onClick, children }: ChoiceButtonProps) {
  return (
    <button
      {...pressable({ disabled, onClick })}
      type="button"
      className={styles.button}
      aria-pressed={selected}
    >
      {children}
    </button>
  );
}
