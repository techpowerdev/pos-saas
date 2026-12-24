import type { ReactNode } from 'react';
import { Button, Icon } from '../platform/index.ts';
import styles from './catalog.module.css';

type BackHeadingProps = { children: ReactNode; onBack: () => void };

/** หัวของหน้าย่อย ปุ่มซ้ายพากลับไปรายการสินค้า */
export function BackHeading({ children, onBack }: BackHeadingProps) {
  return (
    <header className={styles.heading}>
      <Button variant="plain" onClick={onBack}>
        <Icon name="back" />
        สินค้า
      </Button>
      <h1>{children}</h1>
    </header>
  );
}
