import type { ReactNode } from 'react';
import { Button, Card, Notice } from '../platform/index.ts';
import { type DeviceDatabase, useSaleTab } from '../sync/index.ts';
import styles from './sale.module.css';
import { TimeCheck } from './time-check.tsx';

type SaleTabGateProps = {
  database: DeviceDatabase;
  children: (tab: {
    /** `false` คืออาจมีแท็บอื่นขายคั่น */
    isResumed: boolean;
    onTabReplaced: () => void;
  }) => ReactNode;
};

/** ขายและปิดกะได้ทีละแท็บ เพื่อไม่ให้รับเงินบิลเดียวกันสองครั้ง (ADR A5-02) */
export function SaleTabGate(props: SaleTabGateProps) {
  // เปลี่ยนเครื่องแล้วเริ่มหน้าใหม่ บิลของเครื่องเดิมจึงไม่ตามไปอยู่ในฐานของเครื่องใหม่
  return <Gate key={props.database.name} {...props} />;
}

function Gate({ database, children }: SaleTabGateProps) {
  const { state, takeOver, restart } = useSaleTab(database);
  switch (state.name) {
    case 'opening':
      return <Opening />;
    case 'selling':
      return (
        <>
          {children({ isResumed: state.isResumed, onTabReplaced: restart })}
          <TimeCheck />
        </>
      );
    case 'elsewhere':
      return (
        <div className={styles.message}>
          <Card>
            <div className={styles.lock}>
              <h1>แอปเปิดอยู่ในอีกแท็บ</h1>
              <p>
                ขายได้ทีละแท็บ
                <br />
                บิลที่ทำค้างไว้จะตามมาที่แท็บนี้
              </p>
              <Button variant="next" onClick={takeOver}>
                ใช้แท็บนี้แทน
              </Button>
            </div>
          </Card>
        </div>
      );
    case 'failed':
      return <OpenFailed onRetry={restart} />;
  }
}

export const Opening = () => <p className={styles.message}>กำลังเปิดหน้าขาย</p>;

export function OpenFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className={styles.message}>
      <Notice tone="error">
        เปิดหน้าขายไม่สำเร็จ เพราะใช้ข้อมูลในเครื่องไม่ได้ อย่าลบแอปหรือล้างข้อมูล บิลที่ปิดแล้วยังอยู่ในเครื่อง ลองใหม่อีกครั้ง
      </Notice>
      <Button onClick={onRetry}>ลองใหม่</Button>
    </div>
  );
}
