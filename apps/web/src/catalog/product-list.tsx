import type { Catalog, CatalogProduct } from '@pos/core';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Card, formatPrice, Icon, Notice, TextField } from '../platform/index.ts';
import { byName, searchable, searchTextOf } from '../selling/index.ts';
import styles from './catalog.module.css';
import { type CatalogClient, type Connection, codeOf } from './connection.ts';
import { useTask } from './use-task.ts';

/** วาดเพิ่มครั้งละเท่านี้เมื่อเลื่อนใกล้ถึงท้าย */
const PAGE_SIZE = 60;
const UNCATEGORIZED = 'none';

type ProductListProps = {
  catalog: Catalog;
  offline: boolean;
  stale: boolean;
  loadError: string | null;
  client: CatalogClient;
  messageOf: Connection['messageOf'];
  /** `null` คือเพิ่มสินค้าใหม่ */
  onOpen: (product: CatalogProduct | null) => void;
  onCategories: () => void;
  onModifiers: () => void;
  onChanged: (product: CatalogProduct) => void;
  reload: () => Promise<void>;
};

export function ProductList(props: ProductListProps) {
  const { catalog, offline, stale, loadError, client, messageOf, onOpen, onChanged } = props;
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<string | null>(null);
  const { busy, error, setError, run } = useTask(messageOf);
  const wanted = searchable(useDeferredValue(query));
  const { products, searchText, categoryNames } = useMemo(() => prepare(catalog), [catalog]);

  // หมวดที่เลือกไว้อาจถูกเลิกใช้ไปแล้ว
  const category = filter === UNCATEGORIZED || categoryNames.has(filter ?? '') ? filter : null;
  const shown = useMemo(() => {
    if (wanted) return products.filter(({ id }) => searchText.get(id)?.includes(wanted));
    if (category === null) return products;
    return products.filter(({ categoryId }) => (categoryId ?? UNCATEGORIZED) === category);
  }, [products, searchText, wanted, category]);

  const toggle = (product: CatalogProduct) =>
    run(async () => {
      try {
        onChanged(await client.editProduct(product, { isAvailable: !product.isAvailable }));
      } catch (caught) {
        const code = codeOf(caught);
        if (code !== 'product_changed' && code !== 'product_not_found') throw caught;
        // ปุ่มนี้บอกผลที่ต้องการชัดอยู่แล้ว จึงโหลดค่าล่าสุดแล้วให้กดใหม่ถ้ายังไม่ตรง
        await props.reload();
        if (code === 'product_not_found') throw caught;
        setError('มีคนแก้สินค้านี้ก่อนคุณ รายการนี้เป็นค่าล่าสุดแล้ว ถ้ายังไม่ตรงให้กดอีกครั้ง');
      }
    });
  const canEdit = !offline && !stale;

  return (
    <>
      <h1>สินค้า</h1>
      {offline && (
        <Notice icon="cloud">
          ตอนนี้ไม่มีเน็ต ดูสินค้าได้แต่ยังแก้ไม่ได้ ต่อเน็ตแล้วแก้ได้ทันที การขายยังใช้ได้ตามปกติ
        </Notice>
      )}
      {(error ?? loadError) && !offline && (
        <Notice tone="error">
          {error ?? loadError}
          {stale && (
            <Button size="small" onClick={props.reload}>
              ลองใหม่
            </Button>
          )}
        </Notice>
      )}
      <div className={styles.tools}>
        <TextField
          label="ค้นหาสินค้า"
          hideLabel
          type="search"
          icon="search"
          placeholder="ค้นหาชื่อ รหัส หรือบาร์โค้ด"
          autoComplete="off"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {canEdit && (
          <>
            <Button onClick={props.onCategories}>จัดการหมวด</Button>
            <Button onClick={props.onModifiers}>ตัวเลือกเมนู</Button>
            <Button onClick={() => onOpen(null)}>
              <Icon name="plus" />
              เพิ่มสินค้า
            </Button>
          </>
        )}
      </div>
      <fieldset className={styles.categories} aria-label="กรองตามหมวด">
        {[
          { id: null, name: 'ทั้งหมด' },
          ...catalog.categories,
          { id: UNCATEGORIZED, name: 'ไม่มีหมวด' },
        ].map(({ id, name }) => (
          <button
            key={id}
            type="button"
            aria-pressed={!wanted && category === id}
            onClick={() => {
              setFilter(id);
              setQuery('');
            }}
          >
            {name}
          </button>
        ))}
      </fieldset>
      <Rows
        // เปลี่ยนสิ่งที่ค้นแล้วเริ่มวาดจากบนสุด
        key={`${category}/${wanted}`}
        products={shown}
        empty={
          products.length === 0
            ? 'ยังไม่มีสินค้า เริ่มจากเพิ่มสินค้าตัวแรก'
            : wanted
              ? 'ไม่พบสินค้าที่ค้นหา'
              : 'ยังไม่มีสินค้าในหมวดนี้'
        }
        categoryNames={categoryNames}
        canEdit={canEdit}
        busy={busy}
        onOpen={onOpen}
        onToggle={toggle}
      />
    </>
  );
}

function prepare({ categories, products }: Catalog) {
  const order = new Map(categories.map(({ id }, index) => [id, index]));
  const orderOf = (id: string | null) => order.get(id ?? '') ?? order.size;
  return {
    products: products.toSorted(
      (a, b) => orderOf(a.categoryId) - orderOf(b.categoryId) || byName(a.name, b.name),
    ),
    searchText: new Map(products.map((product) => [product.id, searchTextOf(product)])),
    categoryNames: new Map(categories.map(({ id, name }) => [id, name])),
  };
}

type RowActions = {
  canEdit: boolean;
  busy: boolean;
  onOpen: (product: CatalogProduct) => void;
  onToggle: (product: CatalogProduct) => void;
};
type RowsProps = RowActions & {
  products: readonly CatalogProduct[];
  empty: string;
  categoryNames: ReadonlyMap<string, string>;
};

function Rows({ products, empty, categoryNames, ...actions }: RowsProps) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const end = useRef<HTMLDivElement>(null);
  const hasMore = limit < products.length;

  // biome-ignore lint/correctness/useExhaustiveDependencies: limit ทำให้เริ่มจับใหม่ถ้าท้ายรายการยังอยู่ในระยะ
  useEffect(() => {
    if (!hasMore || !end.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setLimit((now) => now + PAGE_SIZE);
      },
      { rootMargin: '800px' },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [hasMore, limit]);

  if (products.length === 0) return <p className={styles.empty}>{empty}</p>;
  return (
    <Card>
      <ul className={styles.rows}>
        {products.slice(0, limit).map((product) => (
          <Row
            key={product.id}
            product={product}
            categoryName={categoryNames.get(product.categoryId ?? '') ?? 'ไม่มีหมวด'}
            {...actions}
          />
        ))}
      </ul>
      {hasMore && <div ref={end} />}
    </Card>
  );
}

type RowProps = RowActions & { product: CatalogProduct; categoryName: string };

function Row(props: RowProps) {
  const { product, categoryName, canEdit, busy, onOpen, onToggle } = props;
  const { name, priceSatang, sellBy, unitName, isAvailable } = product;
  return (
    <li className={styles.row}>
      <button type="button" className={styles.open} onClick={() => onOpen(product)}>
        <span className={styles.name}>
          <strong>{name}</strong>
          <span>
            {categoryName}
            {!isAvailable && <em> หมดชั่วคราว</em>}
          </span>
        </span>
        <strong className={styles.price}>
          {formatPrice(priceSatang)}
          {sellBy === 'weight' && ` / ${unitName}`}
        </strong>
      </button>
      {canEdit && (
        <Button
          size="small"
          disabled={busy}
          aria-label={`${isAvailable ? 'ตั้งว่าหมด' : 'กลับมาขาย'} ${name}`}
          onClick={() => onToggle(product)}
        >
          {isAvailable ? 'ตั้งว่าหมด' : 'กลับมาขาย'}
        </Button>
      )}
    </li>
  );
}
