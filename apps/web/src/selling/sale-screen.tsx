import { type Promptpay, readPromptpay, usesQueue } from '@pos/core';
import { useEffect, useState } from 'react';
import { Button, Card, Notice } from '../platform/index.ts';
import {
  type Cart,
  type CartPayment,
  type DeviceDatabase,
  type OpenShift,
  readCatalog,
  readPayments,
  readPullProgress,
  readShift,
  readShop,
  syncNow,
  useSaleTab,
  watchShopData,
} from '../sync/index.ts';
import { buildCatalog, type Catalog } from './catalog.ts';
import type { AskOwner, Seller } from './discount.ts';
import { OpenShiftPage } from './open-shift.tsx';
import styles from './sale.module.css';
import { SalePage, type TaxInfo } from './sale-page.tsx';
import { forgetUnsavedCart, loadCart } from './use-saved-cart.ts';

type State =
  | { name: 'loading' | 'not-ready' | 'no-doc-series' | 'failed' }
  | {
      name: 'ready';
      catalog: Catalog;
      tax: TaxInfo;
      hasChannel: boolean;
      /** `null` คือร้านยังไม่ใช้พร้อมเพย์ */
      promptpay: Promptpay | null;
      savedCart: Cart;
      savedPayments: readonly CartPayment[];
      /** `null` คือต้องเปิดกะก่อนขาย */
      shift: OpenShift | null;
    };

async function load(database: DeviceDatabase): Promise<State> {
  const { complete } = await readPullProgress(database);
  if (!complete) return { name: 'not-ready' };
  const [rows, { shop, taxProfiles, context }, savedCart, savedPayments, shift] = await Promise.all(
    [
      readCatalog(database),
      readShop(database),
      loadCart(database),
      readPayments(database),
      readShift(database),
    ],
  );
  if (!shop || !context) return { name: 'not-ready' };
  if (!context.docSeries.some(({ docType }) => docType === 'receipt')) {
    return { name: 'no-doc-series' };
  }
  return {
    name: 'ready',
    catalog: buildCatalog(rows),
    tax: { timeZone: shop.timezone, taxProfiles, vatRates: context.vatRates },
    hasChannel: usesQueue(shop),
    promptpay: readPromptpay(shop.settings),
    savedCart,
    savedPayments,
    shift,
  };
}

type SaleScreenProps = {
  database: DeviceDatabase;
  /** คนที่กำลังขาย เปลี่ยนได้ทั้งที่บิลเดิมค้างอยู่ */
  seller: Seller;
  askOwner: AskOwner;
};

/** หน้าขาย อ่านข้อมูลจากในเครื่องเท่านั้น จึงใช้ได้ตอนไม่มีเน็ต */
export function SaleScreen(props: SaleScreenProps) {
  // เปลี่ยนเครื่องแล้วเริ่มหน้าใหม่ บิลของเครื่องเดิมจึงไม่ตามไปอยู่ในฐานของเครื่องใหม่
  return <SaleTab key={props.database.name} {...props} />;
}

/** ขายได้ทีละแท็บ เพื่อไม่ให้รับเงินบิลเดียวกันสองครั้ง (ADR A5-02) */
function SaleTab(props: SaleScreenProps) {
  const { state, takeOver, restart } = useSaleTab(props.database);
  switch (state.name) {
    case 'opening':
      return <Opening />;
    case 'selling':
      return <LoadedSale {...props} isResumed={state.isResumed} onTabReplaced={restart} />;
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

const Opening = () => <p className={styles.message}>กำลังเปิดหน้าขาย</p>;

function OpenFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className={styles.message}>
      <Notice tone="error">
        เปิดหน้าขายไม่สำเร็จ เพราะใช้ข้อมูลในเครื่องไม่ได้ อย่าลบแอปหรือล้างข้อมูล บิลที่ปิดแล้วยังอยู่ในเครื่อง ลองใหม่อีกครั้ง
      </Notice>
      <Button onClick={onRetry}>ลองใหม่</Button>
    </div>
  );
}

type LoadedSaleProps = SaleScreenProps & {
  isResumed: boolean;
  onTabReplaced: () => void;
};

function LoadedSale(props: LoadedSaleProps) {
  const { database, isResumed, onTabReplaced, ...person } = props;
  const [state, setState] = useState<State>({ name: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: กดลองใหม่คือเริ่มอ่านใหม่ทั้งหมด
  useEffect(() => {
    if (!isResumed) forgetUnsavedCart(database);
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
        if (loaded.name !== 'ready') return now;
        // การอ่านที่เริ่มก่อนเปิดกะยังไม่เห็นกะที่เพิ่งเปิด
        const { savedCart, savedPayments } = now;
        return { ...loaded, savedCart, savedPayments, shift: loaded.shift ?? now.shift };
      });
    };
    const stop = watchShopData(database, reload, fail);
    return () => {
      latest += 1;
      stop();
    };
  }, [database, isResumed, attempt]);
  const retry = () => {
    void syncNow();
    setAttempt((now) => now + 1);
  };

  if (state.name === 'ready') {
    const { name: _name, shift, ...shop } = state;
    if (!shift) {
      return (
        <OpenShiftPage
          database={database}
          sellerId={person.seller.id}
          hasCart={shop.savedCart.lines.length > 0}
          onOpened={(opened) =>
            setState((now) => (now.name === 'ready' ? { ...now, shift: opened } : now))
          }
          onTabReplaced={onTabReplaced}
        />
      );
    }
    return <SalePage {...shop} {...person} database={database} onTabReplaced={onTabReplaced} />;
  }
  if (state.name === 'loading') return <Opening />;
  if (state.name === 'failed') return <OpenFailed onRetry={retry} />;
  return (
    <div className={styles.message}>
      {state.name === 'not-ready' ? (
        <Notice icon="cloud">
          ยังไม่พร้อมขาย เครื่องนี้ยังรับข้อมูลร้านไม่ครบ ต่อเน็ตไว้ ได้ครบแล้วหน้าขายจะเปิดเอง
        </Notice>
      ) : (
        <Notice tone="error">ยังขายไม่ได้ เครื่องนี้ไม่มีชุดเลขบิล ต่อเน็ตแล้วให้เจ้าของร้านจับคู่เครื่องนี้ใหม่</Notice>
      )}
      <Button onClick={retry}>ลองใหม่</Button>
    </div>
  );
}
