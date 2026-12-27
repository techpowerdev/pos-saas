import { memo, useRef } from 'react';
import { formatPrice, formatQuantity, IconButton, ignoreRepeatTap } from '../platform/index.ts';
import type { CartLine } from '../sync/index.ts';
import { modifierNames, quantityByProduct } from './cart.ts';
import type { Catalog, Product } from './catalog.ts';
import { NoProducts, usePaging } from './product-grid.tsx';
import styles from './sale.module.css';
import type { OnHandByProduct } from './stock.ts';

/** การแตะที่ห่างกันไม่ถึงนี้คือการแตะรัว ปุ่ม − ที่เพิ่งโผล่หรือหายไปใต้นิ้วต้องไม่เปลี่ยนความหมายของการแตะ */
const RAPID_TAP_MS = 500;

type InRound = {
  quantity: number;
  /** แถวเดียวของเมนูนี้ที่ลดได้ทันที `null` คือมีหลายแถวหรือเป็นของชั่ง ต้องเลือกแถวเอง */
  lineId: number | null;
  options: string;
};

/** สรุปรอบที่กำลังสั่งตามเมนู */
export function roundByProduct(lines: readonly CartLine[]): Map<string, InRound> {
  const quantities = quantityByProduct(lines);
  const round = new Map<string, InRound>();
  for (const line of lines) {
    const { productId, sellBy, id } = line;
    const quantity = quantities.get(productId) ?? 0;
    const isOnlyLine = !round.has(productId);
    round.set(productId, {
      quantity,
      lineId: isOnlyLine && sellBy === 'piece' ? id : null,
      options: isOnlyLine ? modifierNames(line) : 'หลายแบบ',
    });
  }
  return round;
}

type RowProps = {
  product: Product;
  quantity: number;
  lineId: number | null;
  detail: string;
  /** มีเมื่อใกล้หมด */
  lowMilli: number | undefined;
  onPick: (product: Product) => void;
  onLess: (lineId: number | null) => void;
};

const MenuRow = memo(function MenuRow(props: RowProps) {
  const { product, quantity, lineId, detail, lowMilli, onPick, onLess } = props;
  const { name, priceSatang, sellBy, unitName, isAvailable } = product;
  const lastTap = useRef({ isLess: false, at: Number.NEGATIVE_INFINITY });
  /** แตะรัวต่อจากครั้งก่อน `detail` เป็น 0 คือกดด้วยแป้นพิมพ์ ซึ่งเลือกปุ่มเองแล้ว */
  const isRapid = (event: MouseEvent) =>
    event.detail > 0 && event.timeStamp - lastTap.current.at < RAPID_TAP_MS;
  const pick = (event: MouseEvent) => {
    if (!isAvailable) return;
    lastTap.current = { isLess: false, at: event.timeStamp };
    onPick(product);
  };
  return (
    <li className={styles.menuRow} data-in-round={quantity > 0 ? '' : undefined}>
      <button
        type="button"
        className={styles.menuPick}
        aria-disabled={isAvailable ? undefined : true}
        onClick={({ nativeEvent }) => {
          // ลดจนหมดแล้วปุ่ม − หายไป การแตะรัวต่อต้องไม่ใส่กลับ
          if (quantity === 0 && lastTap.current.isLess && isRapid(nativeEvent)) {
            lastTap.current.at = nativeEvent.timeStamp;
            return;
          }
          pick(nativeEvent);
        }}
      >
        <span className={styles.menuText}>
          <span className={styles.menuName}>{name}</span>
          {(detail || (isAvailable && lowMilli !== undefined)) && (
            <span className={styles.menuDetail}>
              {isAvailable && lowMilli !== undefined && (
                <span className={styles.lowStock}>เหลือ {formatQuantity(lowMilli)} </span>
              )}
              {detail}
            </span>
          )}
        </span>
        <span className={styles.menuPrice}>
          <strong>{formatPrice(priceSatang)}</strong>
          {sellBy === 'weight' && `/${unitName}`}
        </span>
        <span className={styles.menuQuantity}>
          {!isAvailable && <span className={styles.soldOut}>หมด</span>}
          {quantity > 0 && (
            <>
              <span className={styles.srOnly}>ในรอบนี้ </span>
              {quantity}
            </>
          )}
        </span>
      </button>
      {quantity > 0 && (
        <span className={styles.menuLess}>
          <IconButton
            icon="minus"
            label={lineId === null ? `เลือก ${name} ที่จะลด` : `ลด ${name}`}
            size="small"
            onClick={({ nativeEvent }) => {
              // ปุ่มนี้เพิ่งโผล่มาใต้นิ้วที่กำลังแตะเพิ่ม
              if (!lastTap.current.isLess && isRapid(nativeEvent)) return pick(nativeEvent);
              lastTap.current = { isLess: true, at: nativeEvent.timeStamp };
              // รายการในรอบนี้ขึ้นมาแทนที่ปุ่มนี้
              if (lineId === null) ignoreRepeatTap(nativeEvent);
              onLess(lineId);
            }}
          />
        </span>
      )}
    </li>
  );
});

type MenuRowsProps = {
  products: readonly Product[];
  modifierGroups: Catalog['modifierGroups'];
  lines: readonly CartLine[];
  /** คงเหลือของสินค้าที่ใกล้หมด */
  lowStock: OnHandByProduct;
  onPick: (product: Product) => void;
  onLess: (lineId: number | null) => void;
  /** มีเมื่อกำลังค้นหาอยู่ */
  onClearSearch: (() => void) | null;
};

/** เมนูแถวละหนึ่งอย่างสำหรับสั่งด้วยมือเดียว ใส่ `key` ใหม่เมื่อเปลี่ยนหมวดหรือคำค้น เพื่อเริ่มจากบนสุด */
export function MenuRows(props: MenuRowsProps) {
  const { products, modifierGroups, lines, lowStock, onPick, onLess, onClearSearch } = props;
  const { limit, scroller, end, hasMore } = usePaging(products.length);
  if (products.length === 0) return <NoProducts onClearSearch={onClearSearch} />;
  const round = roundByProduct(lines);
  return (
    <div ref={scroller} className={styles.menuScroll}>
      <ul className={styles.menuRows}>
        {products.slice(0, limit).map((product) => {
          const picked = round.get(product.id);
          const groups = modifierGroups.get(product.id);
          // แถวที่มีตัวเลือกมีบรรทัดนี้ตั้งแต่ยังไม่แตะ ความสูงจึงไม่เปลี่ยนระหว่างแตะ
          const hint = groups ? `เลือก${groups.map(({ name }) => name).join(', ')}` : '';
          return (
            <MenuRow
              key={product.id}
              product={product}
              quantity={picked?.quantity ?? 0}
              lineId={picked?.lineId ?? null}
              detail={groups ? picked?.options || hint : ''}
              lowMilli={lowStock.get(product.id)}
              onPick={onPick}
              onLess={onLess}
            />
          );
        })}
      </ul>
      {hasMore && <div ref={end} />}
    </div>
  );
}
