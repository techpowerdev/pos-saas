import { type ShopName, updateShopNameSchema } from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { audit } from './audit.ts';
import { ownerOf } from './identity.ts';
import { readTaxStatus } from './tax-status.ts';
import { parse } from './validate.ts';

async function readShopName(
  tx: ShopTransaction,
  shopId: string,
  lock: '' | 'FOR NO KEY UPDATE' = '',
): Promise<ShopName> {
  const { rows } = await tx.query<{ name: string }>(
    `SELECT name FROM pos.shops WHERE id = $1 ${lock}`,
    [shopId],
  );
  const [shop] = rows;
  if (!shop) throw new AppError(404, 'shop_not_found', 'ไม่พบร้านนี้');
  const { current } = await readTaxStatus(tx);
  return { name: shop.name, vatRegistered: current.vatRegistered };
}

export function registerShopName(app: FastifyInstance, { database }: AccountDeps): void {
  app.get('/v1/shop/name', { config: { access: 'owner' } }, (request) => {
    const { shopId } = ownerOf(request);
    return database.withShop(shopId, (tx) => readShopName(tx, shopId));
  });

  // มีผลกับเอกสารทุกใบถัดไป PIN อย่างเดียวจึงไม่พอ
  app.put('/v1/shop/name', { config: { access: 'owner-otp' } }, (request) => {
    const { name } = parse(updateShopNameSchema, request.body);
    const { shopId, staffId } = ownerOf(request);
    return database.withShop(shopId, async (tx): Promise<ShopName> => {
      // FOR UPDATE ชนกับงานอื่นที่เขียนประวัติ ซึ่งล็อกแถวร้านผ่าน foreign key แล้วรอกันเองได้
      const before = await readShopName(tx, shopId, 'FOR NO KEY UPDATE');
      if (before.name === name) return before;
      await tx.query('UPDATE pos.shops SET name = $2 WHERE id = $1', [shopId, name]);
      await audit(tx, {
        shopId,
        staffId,
        deviceId: request.identity.device?.deviceId,
        action: 'shop.update_name',
        entity: 'shop',
        entityId: shopId,
        before: { name: before.name },
        after: { name },
      });
      return { ...before, name };
    });
  });
}
