import { type Promptpay, readPromptpay, usesQueue, usesTables } from '@pos/core';
import { useEffect, useState } from 'react';
import { Button, Notice } from '../platform/index.ts';
import {
  type Cart,
  type CartPayment,
  type CartTable,
  countTickets,
  type DeviceDatabase,
  type OpenShift,
  readCartTable,
  readCatalog,
  readIsOrderOnly,
  readPayments,
  readPullProgress,
  readShift,
  readShop,
  syncNow,
  watchShopData,
} from '../sync/index.ts';
import { buildCatalog, type Catalog } from './catalog.ts';
import type { AskOwner, Seller } from './discount.ts';
import { OpenShiftPage } from './open-shift.tsx';
import styles from './sale.module.css';
import { SaleFloor } from './sale-floor.tsx';
import type { TaxInfo } from './sale-page.tsx';
import { OpenFailed, Opening, SaleTabGate } from './sale-tab-gate.tsx';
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
      /** โต๊ะของบิลที่ทำค้าง `null` คือบิลหน้าร้าน */
      savedTable: CartTable | null;
      /** เจ้าของเปิดใช้โต๊ะ หรือยังมีโต๊ะที่เปิดค้างจากก่อนปิดสวิตช์ */
      hasTables: boolean;
      /** รับออเดอร์อย่างเดียว ไม่ต้องเปิดกะ */
      isOrderOnly: boolean;
      /** `null` คือต้องเปิดกะก่อนขาย */
      shift: OpenShift | null;
    };

async function load(database: DeviceDatabase): Promise<State> {
  const { complete } = await readPullProgress(database);
  if (!complete) return { name: 'not-ready' };
  const savedCart = await loadCart(database);
  const [
    rows,
    { shop, taxProfiles, context },
    savedPayments,
    savedTable,
    tickets,
    shift,
    isOrderOnly,
  ] = await Promise.all([
    readCatalog(database),
    readShop(database),
    readPayments(database),
    readCartTable(database),
    countTickets(database),
    readShift(database),
    readIsOrderOnly(database),
  ]);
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
    savedTable,
    hasTables: usesTables(shop) || tickets > 0 || isOrderOnly,
    isOrderOnly,
    shift,
  };
}

type SaleScreenProps = {
  database: DeviceDatabase;
  /** คนที่กำลังขาย เปลี่ยนได้ทั้งที่บิลเดิมค้างอยู่ */
  seller: Seller;
  askOwner: AskOwner;
  onRenew: () => void;
};

/** หน้าขาย อ่านข้อมูลจากในเครื่องเท่านั้น จึงใช้ได้ตอนไม่มีเน็ต */
export function SaleScreen(props: SaleScreenProps) {
  return (
    <SaleTabGate database={props.database}>
      {({ isResumed, onTabReplaced }) => (
        <LoadedSale {...props} isResumed={isResumed} onTabReplaced={onTabReplaced} />
      )}
    </SaleTabGate>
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
        // ก่อนหน้านี้อยู่หน้าเปิดกะ ไม่มีบิลบนจอ
        if (loaded.isOrderOnly && !now.isOrderOnly && !now.shift) return loaded;
        // การอ่านที่เริ่มก่อนเปิดกะยังไม่เห็นกะที่เพิ่งเปิด
        const { savedCart, savedPayments, savedTable } = now;
        return {
          ...loaded,
          savedCart,
          savedPayments,
          savedTable,
          shift: loaded.shift ?? now.shift,
        };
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
    if (!shift && !shop.isOrderOnly) {
      return (
        <OpenShiftPage
          database={database}
          seller={person.seller}
          onRenew={person.onRenew}
          hasCart={shop.savedCart.lines.length > 0}
          onOpened={async (opened) => {
            // เครื่องที่เพิ่งเปลี่ยนจากรับออเดอร์อย่างเดียวอาจมีรอบที่ยังไม่สั่งซึ่งใหม่กว่าที่อ่านไว้
            const latest = await load(database).catch(() => null);
            setState((now) => {
              const shown = latest?.name === 'ready' ? latest : now;
              return shown.name === 'ready' ? { ...shown, isOrderOnly: false, shift: opened } : now;
            });
          }}
          onTabReplaced={onTabReplaced}
        />
      );
    }
    return <SaleFloor {...shop} {...person} database={database} onTabReplaced={onTabReplaced} />;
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
