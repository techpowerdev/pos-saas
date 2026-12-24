import { Button, IconButton } from './button.tsx';
import styles from './keypad.module.css';

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

export type KeypadKey = (typeof DIGITS)[number] | '0' | '00' | 'backspace';

type KeypadProps = {
  onKey: (key: KeypadKey) => void;
  /** ปิดสำหรับการใส่รหัส */
  doubleZero?: boolean;
};

/** แป้นตัวเลข ส่งแค่ปุ่มที่กด ส่วนความหมายของตัวเลขเป็นเรื่องของหน้าที่ใช้ */
export function Keypad({ onKey, doubleZero = true }: KeypadProps) {
  return (
    <div className={styles.keypad}>
      {DIGITS.map((key) => (
        <Button key={key} onClick={() => onKey(key)}>
          {key}
        </Button>
      ))}
      {doubleZero ? <Button onClick={() => onKey('00')}>00</Button> : <span />}
      <Button onClick={() => onKey('0')}>0</Button>
      <div className={styles.key}>
        <IconButton icon="back" label="ลบตัวท้าย" onClick={() => onKey('backspace')} />
      </div>
    </div>
  );
}
