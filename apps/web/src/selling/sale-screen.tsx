import { useCallback, useEffect, useState } from 'react';
import { Button, Notice } from '../platform/index.ts';
import {
  type CartLine,
  type DeviceDatabase,
  readCatalog,
  readPullProgress,
  readShop,
} from '../sync/index.ts';
import { buildCatalog, type Catalog } from './catalog.ts';
import styles from './sale.module.css';
import { SalePage, type TaxInfo } from './sale-page.tsx';
import { loadCart } from './use-saved-cart.ts';

type State =
  | { name: 'loading' | 'not-ready' | 'failed' }
  | { name: 'ready'; catalog: Catalog; tax: TaxInfo; savedLines: readonly CartLine[] };

async function load(database: DeviceDatabase): Promise<State> {
  const { complete } = await readPullProgress(database);
  if (!complete) return { name: 'not-ready' };
  const [rows, { shop, taxProfiles, context }, savedLines] = await Promise.all([
    readCatalog(database),
    readShop(database),
    loadCart(database),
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
  // เปลี่ยนเครื่องแล้วเริ่มหน้าใหม่ บิลของเครื่องเดิมจึงไม่ตามไปอยู่ในฐานของเครื่องใหม่
  return <LoadedSale key={database.name} database={database} />;
}

function LoadedSale({ database }: { database: DeviceDatabase }) {
  const [state, setState] = useState<State>({ name: 'loading' });
  const start = useCallback(async () => {
    setState(await load(database).catch((): State => ({ name: 'failed' })));
  }, [database]);
  useEffect(() => {
    void start();
  }, [start]);

  if (state.name === 'ready') {
    const { catalog, tax, savedLines } = state;
    return <SalePage catalog={catalog} tax={tax} savedLines={savedLines} database={database} />;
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
