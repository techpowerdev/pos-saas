import { usesQueue } from '@pos/core';
import { useEffect, useState } from 'react';
import { Button, Notice } from '../platform/index.ts';
import {
  type Cart,
  type DeviceDatabase,
  readCatalog,
  readPullProgress,
  readShop,
  syncNow,
  watchShopData,
} from '../sync/index.ts';
import { buildCatalog, type Catalog } from './catalog.ts';
import styles from './sale.module.css';
import { SalePage, type TaxInfo } from './sale-page.tsx';
import { loadCart } from './use-saved-cart.ts';

type State =
  | { name: 'loading' | 'not-ready' | 'failed' }
  | { name: 'ready'; catalog: Catalog; tax: TaxInfo; hasChannel: boolean; savedCart: Cart };

async function load(database: DeviceDatabase): Promise<State> {
  const { complete } = await readPullProgress(database);
  if (!complete) return { name: 'not-ready' };
  const [rows, { shop, taxProfiles, context }, savedCart] = await Promise.all([
    readCatalog(database),
    readShop(database),
    loadCart(database),
  ]);
  if (!shop || !context) return { name: 'not-ready' };
  return {
    name: 'ready',
    catalog: buildCatalog(rows),
    tax: { timeZone: shop.timezone, taxProfiles, vatRates: context.vatRates },
    hasChannel: usesQueue(shop),
    savedCart,
  };
}

/** หน้าขาย อ่านข้อมูลจากในเครื่องเท่านั้น จึงใช้ได้ตอนไม่มีเน็ต */
export function SaleScreen({ database }: { database: DeviceDatabase }) {
  // เปลี่ยนเครื่องแล้วเริ่มหน้าใหม่ บิลของเครื่องเดิมจึงไม่ตามไปอยู่ในฐานของเครื่องใหม่
  return <LoadedSale key={database.name} database={database} />;
}

function LoadedSale({ database }: { database: DeviceDatabase }) {
  const [state, setState] = useState<State>({ name: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: กดลองใหม่คือเริ่มอ่านใหม่ทั้งหมด
  useEffect(() => {
    let latest = 0;
    const fail = () => setState((now) => (now.name === 'ready' ? now : { name: 'failed' }));
    const reload = async () => {
      latest += 1;
      const mine = latest;
      const loaded = await load(database).catch((): State => ({ name: 'failed' }));
      if (mine !== latest) return;
      setState((now) => {
        if (now.name !== 'ready') return loaded;
        // ขายอยู่แล้วรับสินค้าและภาษีชุดใหม่ ส่วนบิลที่ทำอยู่คงราคาเดิม
        return loaded.name === 'ready' ? { ...loaded, savedCart: now.savedCart } : now;
      });
    };
    const stop = watchShopData(database, reload, fail);
    return () => {
      latest += 1;
      stop();
    };
  }, [database, attempt]);
  const retry = () => {
    void syncNow();
    setAttempt((now) => now + 1);
  };

  if (state.name === 'ready') {
    const { name: _name, ...shop } = state;
    return <SalePage {...shop} database={database} />;
  }
  if (state.name === 'loading') return <p className={styles.message}>กำลังเปิดหน้าขาย</p>;
  return (
    <div className={styles.message}>
      {state.name === 'not-ready' ? (
        <Notice icon="cloud">
          ยังไม่พร้อมขาย เครื่องนี้ยังรับข้อมูลร้านไม่ครบ ต่อเน็ตไว้ ได้ครบแล้วหน้าขายจะเปิดเอง
        </Notice>
      ) : (
        <Notice tone="error">
          เปิดหน้าขายไม่สำเร็จ เพราะอ่านข้อมูลในเครื่องไม่ได้ อย่าลบแอปหรือล้างข้อมูล บิลที่ปิดแล้วยังอยู่ในเครื่อง
          ลองใหม่อีกครั้ง
        </Notice>
      )}
      <Button onClick={retry}>ลองใหม่</Button>
    </div>
  );
}
