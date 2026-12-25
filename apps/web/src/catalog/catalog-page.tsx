import type { Catalog, CatalogModifierGroup, CatalogProduct } from '@pos/core';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, type LeaveState, Notice, Snackbar } from '../platform/index.ts';
import { type DeviceDatabase, syncNow, useLocalStock } from '../sync/index.ts';
import styles from './catalog.module.css';
import { CategoryPage } from './category-page.tsx';
import { type Connection, codeOf, createClient } from './connection.ts';
import { ImportPage } from './import-page.tsx';
import { readLocalCatalog } from './local-catalog.ts';
import { countUses, ModifierGroupPage } from './modifier-group-page.tsx';
import { ProductForm } from './product-form.tsx';
import { ProductList } from './product-list.tsx';
import { StarterMenuPage } from './starter-menu-page.tsx';
import { onHandFrom, type StockSource, type StockWorker } from './stock-worker.ts';

type CatalogPageProps = {
  connection: Connection;
  /** ฐานข้อมูลของเครื่องขาย ได้ `null` ถ้าเครื่องนี้ไม่ได้จับคู่ */
  openDatabase: () => Promise<DeviceDatabase | null>;
  /** คนที่ใช้เครื่องขายอยู่ `null` คือมือถือที่ไม่ได้จับคู่ */
  worker: StockWorker | null;
  /** บอกว่าออกจากหน้านี้ตอนนี้แล้วมีอะไรหายหรือไม่ */
  onLeaveStateChange: (state: LeaveState) => void;
  /** ทำ `action` หลังถามผู้ใช้แล้วว่าทิ้งค่าที่ยังไม่บันทึกได้ */
  leave: (action: () => void) => void;
  /** เปิดหน้าย่อยนี้เลย เมื่อทำเสร็จหรือย้อนกลับจะเรียก `onStartClosed` แทนการไปรายการสินค้า */
  start?: CatalogStart | undefined;
  onStartClosed?: (() => void) | undefined;
};

/** วิธีเพิ่มสินค้าของร้านใหม่ */
export type CatalogStart = 'starter' | 'import' | 'product';
const startView = (start: CatalogStart): View =>
  start === 'product' ? { name: 'product', product: null } : { name: start };

type Loaded = { catalog: Catalog; source: 'server' | 'device' };
type View =
  | { name: 'list' | 'categories' | 'modifiers' | 'import' | 'starter' }
  | { name: 'product'; product: CatalogProduct | null };

/** ลองใหม่เองระหว่างที่ไปไม่ถึงเซิร์ฟเวอร์ เพราะเบราว์เซอร์รู้แค่ว่ามีสัญญาณ ไม่รู้ว่าใช้ได้จริง */
const RETRY_MS = 10_000;
const MESSAGE_MS = 5000;

export function CatalogPage(props: CatalogPageProps) {
  const { connection, openDatabase, worker, onLeaveStateChange, leave, start } = props;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [firstView] = useState<View>(() => (start ? startView(start) : { name: 'list' }));
  const [view, setView] = useState(firstView);
  /** คำตอบที่มาหลังออกจากแท็บนี้แล้วต้องไม่พาผู้ใช้ย้ายหน้า */
  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);
  const [message, setMessage] = useState<string | null>(null);

  const [database, setDatabase] = useState<DeviceDatabase | null>(null);
  useEffect(() => {
    if (worker) openDatabase().then(setDatabase, () => {});
  }, [worker, openDatabase]);
  const stock = useLocalStock(database);
  let stockSource: StockSource | null = worker ? null : { type: 'server' };
  if (worker && database) stockSource = { type: 'device', database, stock, worker };

  // ทุกคำขอบอกได้ว่าตอนนี้ไปถึงเซิร์ฟเวอร์หรือไม่
  const client = useMemo(
    () =>
      createClient({
        request: async (...args) => {
          try {
            const result = await connection.request(...args);
            setOffline(false);
            // หน้าขายในเครื่องนี้ได้ข้อมูลใหม่เลย ถ้าดึงไม่สำเร็จรอบถัดไปดึงเอง
            if (args[1] !== 'GET') void syncNow();
            return result;
          } catch (caught) {
            setOffline(codeOf(caught) === 'offline');
            throw caught;
          }
        },
      }),
    [connection],
  );

  /** จำนวนครั้งที่แก้รายการบนจอ */
  const edits = useRef(0);
  /** ลำดับการโหลดที่เริ่มล่าสุด และที่แสดงอยู่ คำตอบของครั้งที่เริ่มก่อนครั้งที่แสดงอยู่เก่ากว่า จึงไม่ใช้ */
  const loads = useRef({ started: 0, shown: 0 });
  const load = useCallback(async () => {
    loads.current.started += 1;
    const { started } = loads.current;
    try {
      let seen: number;
      let catalog: Catalog;
      do {
        // บันทึกเสร็จระหว่างโหลด คำตอบนี้อาจเก่ากว่าที่บันทึก
        seen = edits.current;
        catalog = await client.catalog();
      } while (seen !== edits.current);
      if (started < loads.current.shown) return;
      loads.current.shown = started;
      setLoaded({ catalog, source: 'server' });
      setError(null);
    } catch (caught) {
      if (started < loads.current.shown) return;
      setError(connection.messageOf(caught));
      if (codeOf(caught) !== 'offline') return;
      const database = await openDatabase().catch(() => null);
      const catalog = database && (await readLocalCatalog(database).catch(() => null));
      // ข้อมูลจากเซิร์ฟเวอร์ที่ได้มาก่อนเน็ตหลุดครบกว่าข้อมูลในเครื่อง
      if (catalog) setLoaded((now) => now ?? { catalog, source: 'device' });
    }
  }, [client, connection, openDatabase]);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    const goOffline = () => setOffline(true);
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', load);
    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', load);
    };
  }, [load]);
  useEffect(() => {
    if (!offline) return;
    const timer = setInterval(load, RETRY_MS);
    return () => clearInterval(timer);
  }, [offline, load]);
  useEffect(() => {
    if (message === null) return;
    const timer = setTimeout(() => setMessage(null), MESSAGE_MS);
    return () => clearTimeout(timer);
  }, [message]);

  // กลับจากหน้าย่อยแล้วอยู่ที่แถวเดิม
  const listScroll = useRef(0);
  const isList = view.name === 'list';
  useLayoutEffect(() => {
    window.scrollTo(0, isList ? listScroll.current : 0);
  }, [isList]);
  const open = (next: View) => {
    listScroll.current = window.scrollY;
    setMessage(null);
    setView(next);
  };
  // คำตอบที่มาช้าต้องไม่ปิดหน้าอื่นที่เปิดหลังจากนั้น
  const close = () => {
    if (start && props.onStartClosed && view === firstView) {
      if (isOpen.current) props.onStartClosed();
      return;
    }
    setView((now) => (now === view ? { name: 'list' } : now));
  };
  const backTo = start && view === firstView ? 'เริ่มต้น' : 'สินค้า';

  if (!loaded) {
    return (
      <>
        <h1>สินค้า</h1>
        {error === null ? (
          <p role="status">กำลังเปิดรายการสินค้า</p>
        ) : (
          <>
            {offline ? (
              <Notice icon="cloud">ตอนนี้ไม่มีเน็ต และเครื่องนี้ไม่มีข้อมูลสินค้าเก็บไว้ ต่อเน็ตแล้วลองใหม่</Notice>
            ) : (
              <Notice tone="error">{error}</Notice>
            )}
            <Button onClick={load}>ลองใหม่</Button>
          </>
        )}
      </>
    );
  }

  const { catalog, source } = loaded;
  const change = (update: (catalog: Catalog) => Catalog) => {
    edits.current += 1;
    setLoaded((now) => now && { ...now, catalog: update(now.catalog) });
  };
  const replace = (id: string, product: CatalogProduct | null) =>
    change((now) => ({
      ...now,
      products: [...now.products.filter((item) => item.id !== id), ...(product ? [product] : [])],
    }));

  const replaceGroup = (group: CatalogModifierGroup) =>
    change((now) => ({
      ...now,
      modifierGroups: now.modifierGroups.some(({ id }) => id === group.id)
        ? now.modifierGroups.map((item) => (item.id === group.id ? group : item))
        : [...now.modifierGroups, group],
    }));

  return (
    <>
      <div className={styles.page} hidden={!isList}>
        <ProductList
          catalog={catalog}
          offline={offline}
          // ข้อมูลในเครื่องไม่มีต้นทุน จึงแก้ต่อไม่ได้จนกว่าจะโหลดจากเซิร์ฟเวอร์
          stale={source === 'device'}
          onHandOf={(product) => onHandFrom(stockSource, product)}
          loadError={offline ? null : error}
          client={client}
          messageOf={connection.messageOf}
          onOpen={(product) => open({ name: 'product', product })}
          onImport={() => open({ name: 'import' })}
          onCategories={() => open({ name: 'categories' })}
          onModifiers={() => open({ name: 'modifiers' })}
          onChanged={(product) => replace(product.id, product)}
          reload={load}
        />
        <Snackbar message={message} />
      </div>
      {view.name === 'categories' && (
        <CategoryPage
          catalog={catalog}
          offline={offline}
          client={client}
          messageOf={connection.messageOf}
          onChanged={(categories) => change((now) => ({ ...now, categories }))}
          reload={load}
          onBack={close}
        />
      )}
      {view.name === 'modifiers' && (
        <ModifierGroupPage
          catalog={catalog}
          offline={offline}
          client={client}
          messageOf={connection.messageOf}
          onChanged={replaceGroup}
          reload={load}
          onBack={close}
        />
      )}
      {view.name === 'import' && (
        <ImportPage
          catalog={catalog}
          offline={offline}
          client={client}
          messageOf={connection.messageOf}
          onLeaveStateChange={onLeaveStateChange}
          reload={load}
          backTo={backTo}
          onBack={() => leave(close)}
        />
      )}
      {view.name === 'starter' && (
        <StarterMenuPage
          catalog={catalog}
          offline={offline}
          client={client}
          messageOf={connection.messageOf}
          onLeaveStateChange={onLeaveStateChange}
          reload={load}
          onSaved={(count) => {
            close();
            setMessage(`เพิ่มเมนูตัวอย่าง ${count} รายการแล้ว`);
          }}
          backTo={backTo}
          onBack={() => leave(close)}
        />
      )}
      {view.name === 'product' && (
        <ProductForm
          // ข้อมูลในเครื่องไม่มีต้นทุน เมื่อได้ข้อมูลจากเซิร์ฟเวอร์แล้วจึงเริ่มหน้าใหม่
          key={source}
          product={
            catalog.products.find(({ id }) => id === view.product?.id) ?? view.product ?? null
          }
          categories={catalog.categories}
          modifierGroups={catalog.modifierGroups}
          groupUses={countUses(catalog.products)}
          onGroupChanged={replaceGroup}
          vatRegistered={catalog.vatRegistered}
          stockSource={stockSource}
          onHandChanged={(product, onHandMilli) => replace(product.id, { ...product, onHandMilli })}
          offline={offline}
          stale={source === 'device'}
          client={client}
          messageOf={connection.messageOf}
          onLeaveStateChange={onLeaveStateChange}
          onSaved={(product) => {
            replace(product.id, product);
            close();
            setMessage(`บันทึก ${product.name} แล้ว`);
          }}
          onArchived={(product) => {
            replace(product.id, null);
            close();
            setMessage(`เลิกขาย ${product.name} แล้ว`);
          }}
          reload={load}
          backTo={backTo}
          onBack={() => leave(close)}
        />
      )}
    </>
  );
}
