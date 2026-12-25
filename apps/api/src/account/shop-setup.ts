import { readPromptpay, type ShopSetup } from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { AppError } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { ownerOf } from './identity.ts';
import { readTaxStatus } from './tax-status.ts';

type SetupRow = Omit<ShopSetup, 'hasPromptpay' | 'hasTaxId'> & { settings: unknown };

export function registerShopSetup(app: FastifyInstance, { database }: AccountDeps): void {
  app.get('/v1/shop/setup', { config: { access: 'owner' } }, (request) => {
    const { shopId } = ownerOf(request);
    return database.withShop(shopId, async (tx): Promise<ShopSetup> => {
      const { rows } = await tx.query<SetupRow>(
        `SELECT s.business_type AS "businessType", s.settings,
           (SELECT count(*)::int FROM pos.products
            WHERE shop_id = s.id AND archived_at IS NULL) AS "productCount",
           EXISTS (SELECT 1 FROM pos.devices
                   WHERE shop_id = s.id AND revoked_at IS NULL) AS "hasDevice",
           (SELECT count(*)::int FROM pos.staff
            WHERE shop_id = s.id AND archived_at IS NULL) AS "staffCount",
           EXISTS (SELECT 1 FROM pos.orders WHERE shop_id = s.id) AS "hasSold"
         FROM pos.shops s WHERE s.id = $1`,
        [shopId],
      );
      if (!rows[0]) throw new AppError(404, 'shop_not_found', 'ไม่พบร้านนี้');
      const { settings, ...setup } = rows[0];
      const { current } = await readTaxStatus(tx);
      return {
        ...setup,
        hasPromptpay: readPromptpay(settings) !== null,
        hasTaxId: current.taxId !== null,
      };
    });
  });
}
