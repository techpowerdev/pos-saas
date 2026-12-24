import {
  fromJsonNames,
  type ShopSettings,
  shopSettingsSchema,
  updateShopSettingsSchema,
} from '@pos/core';
import type { FastifyInstance } from 'fastify';
import type { AccountDeps } from './account.ts';
import { audit } from './audit.ts';
import { ownerOf } from './identity.ts';
import { parse } from './validate.ts';

/** `pos.shops.settings` เก็บชื่อช่องแบบ snake_case และช่องที่ยังไม่เคยตั้งจะไม่มี */
export const readShopSettings = (settings: unknown): ShopSettings =>
  shopSettingsSchema.parse(fromJsonNames(settings));

export function registerShopSettings(app: FastifyInstance, { database }: AccountDeps): void {
  app.get('/v1/shop/settings', { config: { access: 'owner' } }, (request) =>
    database.withShop(ownerOf(request).shopId, async (tx) => {
      const { rows } = await tx.query<{ settings: unknown }>('SELECT settings FROM pos.shops');
      return readShopSettings(rows[0]?.settings);
    }),
  );

  app.patch('/v1/shop/settings', { config: { access: 'owner' } }, (request) => {
    const { discountCapBp } = parse(updateShopSettingsSchema, request.body);
    const { shopId, staffId } = ownerOf(request);
    return database.withShop(shopId, async (tx): Promise<ShopSettings> => {
      const { rows } = await tx.query<{ settings: unknown }>(
        'SELECT settings FROM pos.shops WHERE id = $1 FOR UPDATE',
        [shopId],
      );
      const before = readShopSettings(rows[0]?.settings);
      if (before.discountCapBp === discountCapBp) return before;
      await tx.query(
        `UPDATE pos.shops SET settings = settings || jsonb_build_object('discount_cap_bp', $2::int)
         WHERE id = $1`,
        [shopId, discountCapBp],
      );
      await audit(tx, {
        shopId,
        staffId,
        deviceId: request.identity.device?.deviceId,
        action: 'shop.update_settings',
        entity: 'shop',
        entityId: shopId,
        before: { discount_cap_bp: before.discountCapBp },
        after: { discount_cap_bp: discountCapBp },
      });
      return { discountCapBp };
    });
  });
}
