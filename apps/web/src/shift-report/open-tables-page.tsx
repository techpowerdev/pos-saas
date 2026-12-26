import { tableLabel } from '@pos/core';
import type { ReactNode } from 'react';
import { Button, Card, formatBaht, Notice } from '../platform/index.ts';
import { mergeOrdered, type OpenTicket, orderedTotal } from '../sync/index.ts';
import { Line } from './cash-lines.tsx';
import styles from './shift.module.css';

type OpenTablesPageProps = {
  tickets: readonly OpenTicket[];
  /** จุดอื่นที่รับเงินได้ มีอย่างน้อยหนึ่งจุด */
  payAt: readonly string[];
  movements: ReactNode;
  onBack: () => void;
  onCount: () => void;
};

const totalText = ({ items }: OpenTicket) => {
  const total = orderedTotal(mergeOrdered(items));
  return total === null ? '–' : formatBaht(total);
};

/** โต๊ะเป็นของร้านและยังไม่มีเงินเข้าลิ้นชัก จึงปิดกะได้เมื่อจุดอื่นคิดเงินต่อได้ */
export function OpenTablesPage(props: OpenTablesPageProps) {
  const { tickets, payAt, movements, onBack, onCount } = props;
  const others = payAt.join(' หรือ ');
  const isUnsent = tickets.some(({ items }) => items.some((item) => item.isUnsent));
  return (
    <div className={styles.page}>
      {movements}
      <h1>ปิดกะ</h1>
      <Card>
        <h2>ยังมีโต๊ะเปิดอยู่ {tickets.length} โต๊ะ</h2>
        <dl className={styles.lines}>
          {tickets.map((ticket) => (
            <Line
              key={ticket.id}
              label={tableLabel(ticket.tableName)}
              value={totalText(ticket)}
              tone="total"
            />
          ))}
        </dl>
      </Card>
      <Notice>
        ปิดกะของเครื่องนี้ได้ {others} คิดเงินโต๊ะเหล่านี้ต่อ เงินจะเข้าลิ้นชักของ
        {payAt.length > 1 ? 'จุดที่คิดเงิน' : ` ${others}`}
      </Notice>
      {isUnsent && (
        <Notice icon="cloud">มีรายการที่ยังไม่ส่ง จุดอื่นจะเห็นเมื่อเครื่องนี้ต่อเน็ตแล้ว อย่าเพิ่งปิดเครื่องจนส่งครบ</Notice>
      )}
      <Button onClick={onBack}>กลับไปที่โต๊ะ</Button>
      <Button variant="next" onClick={onCount}>
        นับเงินต่อ
      </Button>
    </div>
  );
}
