import { type CatalogProduct, isLow, type StockHistory } from '@pos/core';
import { useEffect, useState } from 'react';
import { Button, Card, formatQuantity, Snackbar } from '../platform/index.ts';
import type { UnsentStock } from '../sync/index.ts';
import styles from './catalog.module.css';
import { type CatalogClient, type Connection, codeOf } from './connection.ts';
import { StockDialog } from './stock-dialog.tsx';
import { reasonName, signed, timeText } from './stock-text.ts';
import { onHandFrom, type StockSource } from './stock-worker.ts';

type StockCardProps = {
  product: CatalogProduct;
  source: StockSource;
  client: CatalogClient;
  messageOf: Connection['messageOf'];
  /** ได้ยอดใหม่จากเซิร์ฟเวอร์ ใช้เมื่อไม่มียอดในเครื่อง */
  onHandChanged?: ((onHandMilli: number) => void) | undefined;
};

type History = Pick<StockHistory, 'movements'> | 'loading' | 'offline' | 'failed';

/** ยอดคงเหลือ รายการล่าสุด และปุ่มปรับของสินค้าที่ตัดสต๊อก */
export function StockCard({ product, source, client, messageOf, onHandChanged }: StockCardProps) {
  const [adjusting, setAdjusting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [history, setHistory] = useState<History>('loading');
  const [attempt, setAttempt] = useState(0);
  const [loadedKey, setLoadedKey] = useState('');
  const { id, unitName } = product;
  const onHand = onHandFrom(source, product);
  const stock = source.type === 'device' ? source.stock : null;
  const unsent = stock?.unsent.filter(({ productId }) => productId === id) ?? [];
  // งานที่เพิ่งส่งสำเร็จย้ายไปอยู่ในรายการของเซิร์ฟเวอร์แล้ว
  const historyKey = `${attempt}/${unsent.map((item) => item.id).join()}`;

  useEffect(() => {
    let isCurrent = true;
    const load = async () => {
      const loaded = await client
        .stockHistory(id)
        .catch((error): History => (codeOf(error) === 'offline' ? 'offline' : 'failed'));
      if (!isCurrent) return;
      setLoadedKey(historyKey);
      // รายการที่มีอยู่ยังใช้ดูได้ แม้โหลดรอบใหม่ไม่สำเร็จ
      setHistory((now) => (typeof loaded === 'string' && typeof now !== 'string' ? now : loaded));
    };
    void load();
    window.addEventListener('online', load);
    return () => {
      isCurrent = false;
      window.removeEventListener('online', load);
    };
  }, [client, id, historyKey]);

  return (
    <Card>
      <div className={styles.fields}>
        <div className={styles.onHand}>
          <h2 className={styles.cardTitle}>คงเหลือ</h2>
          <strong>{onHand === null ? 'ยังไม่รู้ยอด' : `${formatQuantity(onHand)} ${unitName}`}</strong>
          {isLow(product, onHand) && <em>ใกล้หมด</em>}
        </div>
        {source.type === 'device' && (
          <p className={styles.hint}>
            {stock?.asOf
              ? `ยอดจากเซิร์ฟเวอร์เมื่อ ${timeText(stock.asOf)} รวมที่ขายและปรับในเครื่องนี้แล้ว`
              : 'เครื่องนี้ยังไม่เคยได้ยอดจากเซิร์ฟเวอร์ ต่อเน็ตแล้วยอดจะขึ้นเอง รับเข้าหรือปรับได้ก่อน'}
          </p>
        )}
        <Button
          onClick={() => {
            setMessage(null);
            setAdjusting(true);
          }}
        >
          รับเข้าหรือปรับยอด
        </Button>
        <Snackbar message={message} />
        <HistoryList history={history} isLoading={loadedKey !== historyKey} unsent={unsent} />
      </div>
      {adjusting && (
        <StockDialog
          product={product}
          onHandMilli={onHand}
          source={source}
          client={client}
          messageOf={messageOf}
          onSaved={(text, onHandMilli) => {
            setAdjusting(false);
            setMessage(text);
            setAttempt((now) => now + 1);
            if (onHandMilli !== null) onHandChanged?.(onHandMilli);
          }}
          onClose={() => {
            setAdjusting(false);
            setAttempt((now) => now + 1);
          }}
        />
      )}
    </Card>
  );
}

type HistoryListProps = {
  history: History;
  /** รายการที่มีอาจยังไม่รวมงานที่เพิ่งส่ง */
  isLoading: boolean;
  unsent: readonly UnsentStock[];
};

/** การนับบอกจำนวนที่นับได้ เพราะส่วนต่างขึ้นกับว่าบิลไหนมาถึงแล้ว */
const amountText = (deltaMilli: number, countedMilli?: number | null) =>
  typeof countedMilli === 'number' ? `ได้ ${formatQuantity(countedMilli)}` : signed(deltaMilli);

function HistoryList({ history, isLoading, unsent }: HistoryListProps) {
  const movements = typeof history === 'string' ? [] : history.movements;
  const waiting = new Set(unsent.map(({ id }) => id));
  const rows = [
    ...unsent.map((item) => ({
      id: item.id,
      title: reasonName(item.reason),
      detail: `${timeText(item.occurredAt)} รอส่ง`,
      amount:
        item.reason === 'count' ? amountText(0, item.countedMilli) : amountText(item.deltaMilli),
    })),
    // เซิร์ฟเวอร์บันทึกแล้วแต่เครื่องยังไม่ได้คำตอบ แสดงแถวเดียว
    ...movements
      .filter(({ id }) => !waiting.has(id))
      .map(({ id, reason, deltaMilli, countedMilli, staffName, occurredAt }) => ({
        id,
        title: reasonName(reason),
        detail: [timeText(occurredAt), staffName].filter(Boolean).join(' '),
        amount: amountText(deltaMilli, countedMilli),
      })),
  ];
  return (
    <section className={styles.fields} aria-label="รายการล่าสุด">
      <h3 className={styles.hint}>รายการล่าสุด</h3>
      {rows.length > 0 && (
        <ul className={styles.history}>
          {rows.map(({ id, title, detail, amount }) => (
            <li key={id} className={styles.entry}>
              <span className={styles.name}>
                {title}
                <span>{detail}</span>
              </span>
              <strong>{amount}</strong>
            </li>
          ))}
        </ul>
      )}
      {(isLoading || history === 'loading') && <p className={styles.hint}>กำลังโหลด</p>}
      {history === 'offline' && <p className={styles.hint}>ดูรายการของทั้งร้านได้เมื่อมีเน็ต</p>}
      {history === 'failed' && <p className={styles.hint}>โหลดรายการของทั้งร้านไม่สำเร็จ</p>}
      {typeof history !== 'string' && !isLoading && rows.length === 0 && (
        <p className={styles.hint}>ยังไม่มีรายการ เริ่มจากรับเข้าหรือนับใหม่</p>
      )}
    </section>
  );
}
