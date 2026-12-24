import type { Catalog, CatalogProduct } from '@pos/core';
import { type ReactNode, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Card, formatPrice, formatQuantity, TextField } from '../platform/index.ts';
import { byName, searchable, searchTextOf } from '../selling/index.ts';
import styles from './catalog.module.css';
import { isLow } from './stock-text.ts';

/** วาดเพิ่มครั้งละเท่านี้เมื่อเลื่อนใกล้ถึงท้าย */
const PAGE_SIZE = 60;
const UNCATEGORIZED = 'none';

type RowOptions = {
  /** `null` คือยังไม่รู้ยอด */
  onHandOf: (product: CatalogProduct) => number | null;
  onOpen: (product: CatalogProduct) => void;
  /** ปุ่มท้ายแถว */
  rowAction?: ((product: CatalogProduct) => ReactNode) | undefined;
};
type ProductBrowserProps = RowOptions & {
  catalog: Catalog;
  /** ปุ่มข้างช่องค้นหา */
  tools?: ReactNode;
};

/** ค้นหา กรองตามหมวด และรายการสินค้าพร้อมคงเหลือ ใช้ทั้งหน้าของเจ้าของและคนขาย */
export function ProductBrowser({ catalog, tools, ...row }: ProductBrowserProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<string | null>(null);
  const wanted = searchable(useDeferredValue(query));
  const { products, searchText, categoryNames } = useMemo(() => prepare(catalog), [catalog]);

  // หมวดที่เลือกไว้อาจถูกเลิกใช้ไปแล้ว
  const category = filter === UNCATEGORIZED || categoryNames.has(filter ?? '') ? filter : null;
  const shown = useMemo(() => {
    if (wanted) return products.filter(({ id }) => searchText.get(id)?.includes(wanted));
    if (category === null) return products;
    return products.filter(({ categoryId }) => (categoryId ?? UNCATEGORIZED) === category);
  }, [products, searchText, wanted, category]);

  return (
    <>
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
        {tools}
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
        {...row}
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

type RowsProps = RowOptions & {
  products: readonly CatalogProduct[];
  empty: string;
  categoryNames: ReadonlyMap<string, string>;
};

function Rows({ products, empty, categoryNames, ...options }: RowsProps) {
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
            {...options}
          />
        ))}
      </ul>
      {hasMore && <div ref={end} />}
    </Card>
  );
}

type RowProps = RowOptions & { product: CatalogProduct; categoryName: string };

function Row({ product, categoryName, onHandOf, onOpen, rowAction }: RowProps) {
  const { name, priceSatang, sellBy, unitName, isAvailable, trackStock } = product;
  const onHand = trackStock ? onHandOf(product) : null;
  return (
    <li className={styles.row}>
      <button type="button" className={styles.open} onClick={() => onOpen(product)}>
        <span className={styles.name}>
          <strong>{name}</strong>
          <span>
            {categoryName}
            {onHand !== null && ` เหลือ ${formatQuantity(onHand)} ${unitName}`}
            {isLow(product, onHand) && <em> ใกล้หมด</em>}
            {!isAvailable && <em> หมดชั่วคราว</em>}
          </span>
        </span>
        <strong className={styles.price}>
          {formatPrice(priceSatang)}
          {sellBy === 'weight' && ` / ${unitName}`}
        </strong>
      </button>
      {rowAction?.(product)}
    </li>
  );
}
