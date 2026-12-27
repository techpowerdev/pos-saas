import { useState } from 'react';
import { Button, Card, formatBaht, Notice } from '../platform/index.ts';
import {
  AFTER_COUNT_TEXT,
  type CashMovement,
  cashMoveTitle,
  saleTimeIso,
  timeText,
} from '../sync/index.ts';
import styles from './shift.module.css';

/** ยาวกว่านี้จะดันช่องนับเงินลงไปไกล */
const SHOWN_AT_FIRST = 3;

/** รายการจากเซิร์ฟเวอร์อาจมีเหตุผลใหม่ที่แอปรุ่นนี้ยังไม่รู้จัก */
export type ShownMovement = Omit<CashMovement, 'reason'> & { reason: string };

export function MovementList({ movements }: { movements: readonly ShownMovement[] }) {
  const now = saleTimeIso();
  return (
    <ul className={styles.movements}>
      {movements.map((movement) => (
        <li key={movement.opId} className={styles.movement}>
          <div>
            <strong>{cashMoveTitle(movement)}</strong>
            <small>
              {timeText(movement.at, now)}
              {movement.byName && ` โดย ${movement.byName}`}
            </small>
            {movement.afterCount && <small className={styles.flag}>{AFTER_COUNT_TEXT}</small>}
          </div>
          <strong>
            {movement.kind === 'pay_in'
              ? `+${formatBaht(movement.amountSatang)}`
              : formatBaht(-movement.amountSatang)}
          </strong>
        </li>
      ))}
    </ul>
  );
}

type CashMovementsCardProps = {
  /** เรียงจากใหม่สุด `null` คืออ่านไม่ได้ ซึ่งต้องไม่บอกว่าไม่มีรายการ ไม่งั้นคนขายบันทึกซ้ำ */
  movements: readonly CashMovement[] | null;
  /** ผลของรายการที่เพิ่งบันทึก */
  message: string | null;
  isBusy: boolean;
  onRecord: () => void;
  onRetry: () => void;
};

/** ไม่แสดงผลรวม คนนับจึงไม่ใช้เดายอดที่ควรมี */
export function CashMovementsCard(props: CashMovementsCardProps) {
  const { movements, message, isBusy, onRecord, onRetry } = props;
  const [showsAll, setShowsAll] = useState(false);
  const hidden = (movements?.length ?? 0) - SHOWN_AT_FIRST;
  return (
    <Card>
      <div className={styles.side}>
        <h2>เงินเข้า-ออกในกะนี้</h2>
        <div role="status">{message}</div>
        {movements === null ? (
          <>
            <Notice tone="error">ยังแสดงรายการไม่ได้ รายการที่บันทึกแล้วยังอยู่ในเครื่อง ไม่ต้องบันทึกซ้ำ</Notice>
            <Button disabled={isBusy} onClick={onRetry}>
              อ่านรายการอีกครั้ง
            </Button>
          </>
        ) : movements.length === 0 ? (
          <p className={styles.detail}>ยังไม่มีรายการ หยิบเงินออกหรือใส่เงินเข้าลิ้นชักให้บันทึกที่นี่</p>
        ) : (
          <MovementList movements={showsAll ? movements : movements.slice(0, SHOWN_AT_FIRST)} />
        )}
        {hidden > 0 && !showsAll && (
          <Button onClick={() => setShowsAll(true)}>
            ดูอีก {hidden.toLocaleString('en')} รายการ
          </Button>
        )}
        <Button disabled={isBusy} onClick={onRecord}>
          บันทึกเงินเข้า-ออก
        </Button>
      </div>
    </Card>
  );
}
