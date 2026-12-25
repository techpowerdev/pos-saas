import { ChoiceButton } from '../platform/index.ts';
import styles from './account.module.css';

type ChoiceProps = {
  title: string;
  detail: string;
  selected: boolean;
  onClick: () => void;
};

/** ตัวเลือกเต็มแถวที่มีคำอธิบาย วางใน `styles.choices` */
export const Choice = ({ title, detail, selected, onClick }: ChoiceProps) => (
  <ChoiceButton selected={selected} onClick={onClick}>
    <span className={styles.choice}>
      <span>{title}</span>
      <span>{detail}</span>
    </span>
  </ChoiceButton>
);
