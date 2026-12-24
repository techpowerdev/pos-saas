import type { Catalog, CatalogProduct } from '@pos/core';
import { useEffect, useMemo, useState } from 'react';
import { Card, formatPrice, Notice } from '../platform/index.ts';
import { type DeviceDatabase, useLocalStock, watchShopData } from '../sync/index.ts';
import { BackHeading } from './back-heading.tsx';
import styles from './catalog.module.css';
import { type Connection, createClient } from './connection.ts';
import { readLocalCatalog } from './local-catalog.ts';
import { ProductBrowser } from './product-browser.tsx';
import { StockCard } from './stock-card.tsx';
import { onHandFrom, type StockSource, type StockWorker } from './stock-worker.ts';

type StockPageProps = { connection: Connection; database: DeviceDatabase; worker: StockWorker };

/** หน้าสินค้าของคนขาย ดูราคาและคงเหลือ และปรับสต๊อก แก้สินค้าไม่ได้ ใช้ได้ตอนไม่มีเน็ต */
export function StockPage({ connection, database, worker }: StockPageProps) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [problem, setProblem] = useState<'not-ready' | 'failed' | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const client = useMemo(() => createClient(connection), [connection]);
  const stock = useLocalStock(database);

  useEffect(() => {
    let isCurrent = true;
    const load = async () => {
      try {
        const loaded = await readLocalCatalog(database);
        if (!isCurrent) return;
        if (loaded) setCatalog(loaded);
        setProblem(loaded ? null : 'not-ready');
      } catch {
        if (isCurrent) setProblem('failed');
      }
    };
    const stop = watchShopData(database, load, () => setProblem('failed'));
    return () => {
      isCurrent = false;
      stop();
    };
  }, [database]);

  const source: StockSource = { type: 'device', database, stock, worker };
  const product = catalog?.products.find(({ id }) => id === openId);
  if (!catalog) {
    return (
      <>
        <h1>สินค้า</h1>
        {problem === null && <p role="status">กำลังเปิดรายการสินค้า</p>}
        {problem === 'not-ready' && (
          <Notice icon="cloud">เครื่องนี้ยังรับข้อมูลร้านไม่ครบ ต่อเน็ตไว้ ได้ครบแล้วรายการจะขึ้นเอง</Notice>
        )}
        {problem === 'failed' && (
          <Notice tone="error">อ่านข้อมูลในเครื่องไม่ได้ ปิดแล้วเปิดแอปใหม่ อย่าลบแอปหรือล้างข้อมูล</Notice>
        )}
      </>
    );
  }
  return (
    <>
      <div className={styles.page} hidden={product !== undefined}>
        <h1>สินค้า</h1>
        <ProductBrowser
          catalog={catalog}
          onHandOf={(item) => onHandFrom(source, item)}
          onOpen={({ id }) => {
            setOpenId(id);
            window.scrollTo(0, 0);
          }}
        />
      </div>
      {product && (
        <>
          <BackHeading onBack={() => setOpenId(null)}>{product.name}</BackHeading>
          <Facts product={product} catalog={catalog} />
          {product.trackStock ? (
            <StockCard
              product={product}
              source={source}
              client={client}
              messageOf={connection.messageOf}
            />
          ) : (
            <Card>
              <p>ไม่ตัดสต๊อก สินค้านี้จึงไม่มียอดคงเหลือ</p>
            </Card>
          )}
        </>
      )}
    </>
  );
}

function Facts({ product, catalog }: { product: CatalogProduct; catalog: Catalog }) {
  const { priceSatang, sellBy, unitName, categoryId, sku, barcodes, isAvailable } = product;
  const category = catalog.categories.find(({ id }) => id === categoryId)?.name;
  return (
    <Card>
      <dl className={styles.facts}>
        <dt>ราคาขาย</dt>
        <dd>
          {formatPrice(priceSatang)} บาท{sellBy === 'weight' && ` / ${unitName}`}
        </dd>
        <dt>หมวด</dt>
        <dd>{category ?? 'ไม่มีหมวด'}</dd>
        {sku && (
          <>
            <dt>รหัสสินค้า</dt>
            <dd>{sku}</dd>
          </>
        )}
        {barcodes.length > 0 && (
          <>
            <dt>บาร์โค้ด</dt>
            <dd>{barcodes.join(', ')}</dd>
          </>
        )}
        {!isAvailable && (
          <>
            <dt>สถานะ</dt>
            <dd>หมดชั่วคราว</dd>
          </>
        )}
      </dl>
    </Card>
  );
}
