import { memo, useEffect, useRef, useState } from 'react';
import { Button, formatPrice, formatQuantity } from '../platform/index.ts';
import type { Product } from './catalog.ts';
import styles from './sale.module.css';
import type { OnHandByProduct } from './stock.ts';

/**
 * วาดเพิ่มครั้งละเท่านี้เมื่อเลื่อนใกล้ถึงท้าย ร้านที่มีสินค้าหลายพันจึงไม่ต้องวาดทั้งหมดทุกครั้ง
 * ยิ่งวาดไว้มาก การเปิดหน้าต่างยิ่งช้า เพราะเบราว์เซอร์คำนวณหน้าตาของทุกชิ้นใหม่
 */
const PAGE_SIZE = 30;

/** พยัญชนะตัวแรกของชื่อ เพราะสระหน้าอย่าง "เ" ตัวเดียวอ่านไม่รู้เรื่อง */
const initialOf = (name: string) => /[ก-ฮA-Za-z0-9]/.exec(name)?.[0].toUpperCase() ?? '';

type TileProps = {
  product: Product;
  quantity: number;
  /** มีเมื่อใกล้หมด */
  lowMilli: number | undefined;
  onPick: (product: Product) => void;
};

const ProductTile = memo(function ProductTile(props: TileProps) {
  const { product, quantity, lowMilli, onPick } = props;
  const { name, priceSatang, sellBy, unitName, isAvailable } = product;
  return (
    <button
      type="button"
      className={styles.tile}
      data-in-cart={quantity > 0 ? '' : undefined}
      aria-disabled={isAvailable ? undefined : true}
      onClick={() => {
        if (isAvailable) onPick(product);
      }}
    >
      <span className={styles.tileArt} aria-hidden="true">
        {initialOf(name)}
      </span>
      <span className={styles.tileText}>
        <span className={styles.tileName}>{name}</span>
        <span className={styles.tilePrice}>
          <span>
            <strong>{formatPrice(priceSatang)}</strong>
            {sellBy === 'weight' && `/${unitName}`}
          </span>
          {!isAvailable && <span className={styles.soldOut}>หมด</span>}
          {isAvailable && lowMilli !== undefined && (
            <span className={styles.lowStock}>เหลือ {formatQuantity(lowMilli)}</span>
          )}
        </span>
      </span>
      {quantity > 0 && (
        <span className={styles.badge}>
          <span className={styles.srOnly}>ในบิล </span>
          {quantity}
        </span>
      )}
    </button>
  );
});

/** วาดรายการยาวเพิ่มเมื่อเลื่อนใกล้ถึงท้าย */
export function usePaging(total: number) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const scroller = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const hasMore = limit < total;

  // สร้างตัวจับใหม่ทุกครั้งที่วาดเพิ่ม เพราะถ้าท้ายรายการยังอยู่ในระยะ ตัวเดิมจะไม่แจ้งซ้ำ
  // biome-ignore lint/correctness/useExhaustiveDependencies: limit ทำให้เริ่มจับใหม่
  useEffect(() => {
    if (!hasMore || !end.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setLimit((now) => now + PAGE_SIZE);
      },
      { root: scroller.current, rootMargin: '600px' },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [hasMore, limit]);

  return { limit, scroller, end, hasMore };
}

/** `onClearSearch` มีเมื่อกำลังค้นหาอยู่ */
export const NoProducts = ({ onClearSearch }: { onClearSearch: (() => void) | null }) => (
  <div className={styles.noProducts}>
    <p>{onClearSearch ? 'ไม่พบสินค้าที่ค้นหา' : 'ยังไม่มีสินค้าในหมวดนี้'}</p>
    {onClearSearch && <Button onClick={onClearSearch}>ล้างคำค้น</Button>}
  </div>
);

type GridProps = {
  products: readonly Product[];
  quantities: ReadonlyMap<string, number>;
  /** คงเหลือของสินค้าที่ใกล้หมด */
  lowStock: OnHandByProduct;
  onPick: (product: Product) => void;
  /** มีเมื่อกำลังค้นหาอยู่ */
  onClearSearch: (() => void) | null;
};

/** ใส่ `key` ใหม่เมื่อเปลี่ยนหมวดหรือคำค้น เพื่อเริ่มจากบนสุด */
export const ProductGrid = memo(function ProductGrid(props: GridProps) {
  const { products, quantities, lowStock, onPick, onClearSearch } = props;
  const { limit, scroller, end, hasMore } = usePaging(products.length);

  if (products.length === 0) return <NoProducts onClearSearch={onClearSearch} />;
  return (
    <div ref={scroller} className={styles.gridScroll}>
      <div className={styles.grid}>
        {products.slice(0, limit).map((product) => (
          <ProductTile
            key={product.id}
            product={product}
            quantity={quantities.get(product.id) ?? 0}
            lowMilli={lowStock.get(product.id)}
            onPick={onPick}
          />
        ))}
      </div>
      {hasMore && <div ref={end} />}
    </div>
  );
});
