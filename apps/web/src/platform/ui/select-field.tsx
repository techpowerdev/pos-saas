import { useId } from 'react';
import styles from './text-field.module.css';

type SelectFieldProps = {
  label: string;
  options: readonly { value: string; label: string }[];
  /** ถ้าไม่ตรงกับตัวเลือกใด ช่องจะว่างให้เลือกใหม่ */
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  error?: string | undefined;
};

/** เลือกหนึ่งอย่างจากรายการที่ยาว ถ้ามีไม่กี่ตัวเลือกให้ใช้ ChoiceGroup */
export function SelectField({
  label,
  options,
  value,
  onChange,
  disabled = false,
  error,
}: SelectFieldProps) {
  const id = useId();
  const isKnown = options.some((option) => option.value === value);
  return (
    <div className={styles.field} data-invalid={error ? '' : undefined}>
      <label className={styles.label} htmlFor={id}>
        {label}
      </label>
      <div className={styles.box}>
        <select
          id={id}
          className={styles.input}
          value={isKnown ? value : ''}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-note` : undefined}
          onChange={(event) => onChange(event.target.value)}
        >
          {!isKnown && (
            <option value="" disabled>
              กรุณาเลือก
            </option>
          )}
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      {error && (
        <span id={`${id}-note`} className={styles.error}>
          {error}
        </span>
      )}
    </div>
  );
}
