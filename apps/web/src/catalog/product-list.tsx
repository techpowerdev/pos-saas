import type { Catalog, CatalogProduct } from '@pos/core';
import { Button, Icon, Notice } from '../platform/index.ts';
import { type CatalogClient, type Connection, codeOf } from './connection.ts';
import { ProductBrowser } from './product-browser.tsx';
import { useTask } from './use-task.ts';

type ProductListProps = {
  catalog: Catalog;
  offline: boolean;
  stale: boolean;
  loadError: string | null;
  client: CatalogClient;
  messageOf: Connection['messageOf'];
  /** `null` คือยังไม่รู้ยอด */
  onHandOf: (product: CatalogProduct) => number | null;
  /** `null` คือเพิ่มสินค้าใหม่ */
  onOpen: (product: CatalogProduct | null) => void;
  onImport: () => void;
  onCategories: () => void;
  onModifiers: () => void;
  onChanged: (product: CatalogProduct) => void;
  reload: () => Promise<void>;
};

export function ProductList(props: ProductListProps) {
  const { catalog, offline, stale, loadError, client, messageOf, onOpen, onChanged } = props;
  const { busy, error, setError, run } = useTask(messageOf);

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
      <ProductBrowser
        catalog={catalog}
        onHandOf={props.onHandOf}
        onOpen={onOpen}
        tools={
          canEdit && (
            <>
              <Button onClick={props.onCategories}>จัดการหมวด</Button>
              <Button onClick={props.onModifiers}>ตัวเลือกเมนู</Button>
              <Button onClick={props.onImport}>นำเข้าจาก Excel</Button>
              <Button onClick={() => onOpen(null)}>
                <Icon name="plus" />
                เพิ่มสินค้า
              </Button>
            </>
          )
        }
        rowAction={
          canEdit
            ? (product) => {
                const action = product.isAvailable ? 'ตั้งว่าหมด' : 'กลับมาขาย';
                return (
                  <Button
                    size="small"
                    disabled={busy}
                    aria-label={`${action} ${product.name}`}
                    onClick={() => toggle(product)}
                  >
                    {action}
                  </Button>
                );
              }
            : undefined
        }
      />
    </>
  );
}
