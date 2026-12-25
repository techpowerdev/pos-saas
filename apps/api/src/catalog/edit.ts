import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit, ownerOf } from '../account/index.ts';
import type { Database, ShopTransaction } from '../platform/index.ts';

export const idParams = z.object({ id: z.guid() });

type Change = {
  action: 'create' | 'update' | 'archive' | 'import';
  entity: 'product' | 'category' | 'modifier_group';
  id: string;
  /** ชื่อช่องเป็น snake_case และใส่เฉพาะช่องที่เปลี่ยน */
  before?: object;
  after?: object;
};

export type CatalogEdit = {
  tx: ShopTransaction;
  shopId: string;
  record: (change: Change) => Promise<void>;
};

/**
 * ทางเดียวที่แก้สินค้าและหมวด ทำทีละคำสั่งต่อร้าน เพดานจำนวน เลขซ้ำ และลำดับหมวดจึงตรวจก่อนเขียนได้
 * และไม่ค้างรอกันระหว่างแถวสินค้ากับ `shop_revs` ที่ทุกการเขียนต้องล็อก
 */
export function editCatalog<T>(
  database: Database,
  request: FastifyRequest,
  work: (edit: CatalogEdit) => Promise<T>,
  { heavy } = { heavy: false },
): Promise<T> {
  const { shopId, staffId } = ownerOf(request);
  return database.withShop(
    shopId,
    async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('catalog:' || $1, 0))", [
        shopId,
      ]);
      return work({
        tx,
        shopId,
        record: ({ action, entity, id, ...values }) =>
          audit(tx, {
            shopId,
            staffId,
            deviceId: request.identity.device?.deviceId,
            action: `${entity}.${action}`,
            entity,
            entityId: id,
            ...values,
          }),
      });
    },
    { heavy },
  );
}
