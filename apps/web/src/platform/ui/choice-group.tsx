import type { ReactNode } from 'react';
import { ChoiceButton } from './button.tsx';
import styles from './choice-group.module.css';

type ChoiceGroupProps<Value extends string> = {
  label: string;
  options: readonly { value: Value; label: ReactNode }[];
  value: Value | null;
  onChange: (value: Value) => void;
};

/** เลือกได้อันเดียว เช่น กินที่ร้านหรือกลับบ้าน */
export function ChoiceGroup<Value extends string>({
  label,
  options,
  value,
  onChange,
}: ChoiceGroupProps<Value>) {
  return (
    <fieldset className={styles.group}>
      <legend className={styles.legend}>{label}</legend>
      <div className={styles.options}>
        {options.map((option) => (
          <ChoiceButton
            key={option.value}
            selected={option.value === value}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </ChoiceButton>
        ))}
      </div>
    </fieldset>
  );
}
