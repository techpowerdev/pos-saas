import { IconButton } from './button.tsx';
import styles from './quantity-stepper.module.css';

type QuantityStepperProps = {
  /** ชื่อสิ่งที่นับ ใช้แยกปุ่มของแต่ละแถวให้โปรแกรมอ่านจอ */
  name: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  size?: 'large' | 'small';
};

export function QuantityStepper({
  name,
  value,
  onChange,
  min = 1,
  max = Number.POSITIVE_INFINITY,
  size = 'small',
}: QuantityStepperProps) {
  return (
    <div className={styles.stepper} data-size={size}>
      <IconButton
        icon="minus"
        label={`ลดจำนวน ${name}`}
        size={size}
        disabled={value <= min}
        onClick={() => onChange(value - 1)}
      />
      <span className={styles.value} aria-live="polite">
        {value}
      </span>
      <IconButton
        icon="plus"
        label={`เพิ่มจำนวน ${name}`}
        size={size}
        disabled={value >= max}
        onClick={() => onChange(value + 1)}
      />
    </div>
  );
}
