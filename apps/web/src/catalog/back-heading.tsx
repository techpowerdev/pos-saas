import type { ReactNode } from 'react';
import { Button, Icon } from '../platform/index.ts';
import styles from './catalog.module.css';

type BackHeadingProps = { children: ReactNode; backTo?: string; onBack: () => void };

/** หัวของหน้าย่อย ปุ่มซ้ายพากลับไปหน้า `backTo` */
export function BackHeading({ children, backTo = 'สินค้า', onBack }: BackHeadingProps) {
  return (
    <header className={styles.heading}>
      <Button variant="plain" onClick={onBack}>
        <Icon name="back" />
        {backTo}
      </Button>
      <h1>{children}</h1>
    </header>
  );
}
