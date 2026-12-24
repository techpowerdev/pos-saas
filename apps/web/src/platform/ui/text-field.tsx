import { type ComponentProps, useId } from 'react';
import { Icon, type IconName } from './icon.tsx';
import styles from './text-field.module.css';

type TextFieldProps = Omit<
  ComponentProps<'input'>,
  'id' | 'className' | 'style' | 'aria-label' | 'aria-invalid' | 'aria-describedby'
> & {
  label: string;
  /** ใช้เมื่อมีไอคอนหรือข้อความในช่องที่บอกความหมายแล้ว เช่น ช่องค้นหา */
  hideLabel?: boolean;
  icon?: IconName;
  /** หน่วยท้ายช่อง เช่น บาท */
  suffix?: string;
  hint?: string | undefined;
  /** บอกวิธีแก้ เช่น "ใส่เป็นตัวเลข เช่น 10" */
  error?: string | undefined;
};

export function TextField({
  label,
  hideLabel = false,
  icon,
  suffix,
  hint,
  error,
  ...input
}: TextFieldProps) {
  const id = useId();
  const note = error || hint;
  return (
    <div className={styles.field} data-invalid={error ? '' : undefined}>
      {!hideLabel && (
        <label className={styles.label} htmlFor={id}>
          {label}
        </label>
      )}
      <div className={styles.box}>
        {icon && <Icon name={icon} />}
        <input
          {...input}
          id={id}
          className={styles.input}
          aria-label={hideLabel ? label : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={note ? `${id}-note` : undefined}
        />
        {suffix && <span className={styles.hint}>{suffix}</span>}
      </div>
      {note && (
        <span id={`${id}-note`} className={error ? styles.error : styles.hint}>
          {note}
        </span>
      )}
    </div>
  );
}
