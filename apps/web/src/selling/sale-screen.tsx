import { useCallback, useEffect, useState } from 'react';
import { Button, Notice } from '../platform/index.ts';
import {
  type CartLine,
  type DeviceDatabase,
  readCart,
  readCatalog,
  readPullProgress,
  readShop,
  saveCart,
} from '../sync/index.ts';
import { buildCatalog, type Catalog } from './catalog.ts';
import styles from './sale.module.css';
import { SalePage, type TaxInfo } from './sale-page.tsx';

type State =
  | { name: 'loading' | 'not-ready' | 'failed' }
  | { name: 'ready'; catalog: Catalog; tax: TaxInfo; savedLines: readonly CartLine[] };

async function load(database: DeviceDatabase): Promise<State> {
  const { complete } = await readPullProgress(database);
  if (!complete) return { name: 'not-ready' };
  const [rows, { shop, taxProfiles, context }, savedLines] = await Promise.all([
    readCatalog(database),
    readShop(database),
    readCart(database),
  ]);
  if (!shop || !context) return { name: 'not-ready' };
  return {
    name: 'ready',
    catalog: buildCatalog(rows),
    tax: { timeZone: shop.timezone, taxProfiles, vatRates: context.vatRates },
    savedLines,
  };
}

/** หน้าขาย อ่านข้อมูลจากในเครื่องเท่านั้น จึงใช้ได้ตอนไม่มีเน็ต */
export function SaleScreen({ database }: { database: DeviceDatabase }) {
  const [state, setState] = useState<State>({ name: 'loading' });
  const start = useCallback(async () => {
    setState(await load(database).catch((): State => ({ name: 'failed' })));
  }, [database]);
  const save = useCallback((lines: readonly CartLine[]) => saveCart(database, lines), [database]);
  useEffect(() => {
    void start();
  }, [start]);

  if (state.name === 'ready') {
    const { catalog, tax, savedLines } = state;
    return <SalePage catalog={catalog} tax={tax} savedLines={savedLines} onSave={save} />;
  }
  if (state.name === 'loading') return <p className={styles.message}>กำลังเปิดหน้าขาย</p>;
  return (
    <div className={styles.message}>
      {state.name === 'not-ready' ? (
        <Notice icon="cloud">ยังไม่พร้อมขาย เครื่องนี้ยังรับข้อมูลร้านไม่ครบ ต่อเน็ตไว้แล้วลองใหม่</Notice>
      ) : (
        <Notice tone="error">
          เปิดหน้าขายไม่สำเร็จ เพราะอ่านข้อมูลในเครื่องไม่ได้ อย่าลบแอปหรือล้างข้อมูล บิลที่ปิดแล้วยังอยู่ในเครื่อง
          ลองใหม่อีกครั้ง
        </Notice>
      )}
      <Button onClick={start}>ลองใหม่</Button>
    </div>
  );
}
