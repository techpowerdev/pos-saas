import {
  fromJsonNames,
  type ShopSettings,
  serviceChargeRate,
  shopDiscountSchema,
  updateShopSettingsSchema,
  usesTables,
} from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { audit } from './audit.ts';
import { ownerOf } from './identity.ts';
import { parse } from './validate.ts';

/** `pos.shops.settings` เก็บชื่อช่องแบบ snake_case และช่องที่ยังไม่เคยตั้งจะไม่มี */
export const readShopSettings = (settings: unknown) =>
  shopDiscountSchema.parse(fromJsonNames(settings));

type ShopRow = { businessType: string; modules: Record<string, unknown>; settings: unknown };

async function readSettings(
  tx: ShopTransaction,
  shopId: string,
  lock: '' | 'FOR NO KEY UPDATE' = '',
): Promise<ShopSettings> {
  const { rows } = await tx.query<ShopRow>(
    `SELECT business_type AS "businessType", modules, settings FROM pos.shops
     WHERE id = $1 ${lock}`,
    [shopId],
  );
  const [shop] = rows;
  if (!shop) throw new AppError(404, 'shop_not_found', 'ไม่พบร้านนี้');
  const { queue } = shop.modules;
  return {
    ...readShopSettings(shop.settings),
    businessType: shop.businessType,
    usesQueue: typeof queue === 'boolean' ? queue : null,
    usesTables: usesTables(shop),
    serviceChargeBp: serviceChargeRate(shop),
  };
}

const COLUMNS = {
  discountCapBp: 'discount_cap_bp',
  businessType: 'business_type',
  usesQueue: 'uses_queue',
  usesTables: 'uses_tables',
  serviceChargeBp: 'service_charge_bp',
} as const satisfies Record<keyof ShopSettings, string>;
const FIELDS = Object.keys(COLUMNS) as (keyof ShopSettings)[];

export function registerShopSettings(app: FastifyInstance, { database }: AccountDeps): void {
  app.get('/v1/shop/settings', { config: { access: 'owner' } }, (request) => {
    const { shopId } = ownerOf(request);
    return database.withShop(shopId, (tx) => readSettings(tx, shopId));
  });

  app.patch('/v1/shop/settings', { config: { access: 'owner' } }, (request) => {
    const change = parse(updateShopSettingsSchema, request.body);
    const { shopId, staffId } = ownerOf(request);
    return database.withShop(shopId, async (tx): Promise<ShopSettings> => {
      // FOR UPDATE ชนกับงานอื่นที่เขียนประวัติ ซึ่งล็อกแถวร้านผ่าน foreign key แล้วรอกันเองได้
      const before = await readSettings(tx, shopId, 'FOR NO KEY UPDATE');
      const changed = FIELDS.filter(
        (field) => change[field] !== undefined && change[field] !== before[field],
      );
      if (changed.length === 0) return before;
      const sent = (field: keyof ShopSettings) =>
        changed.includes(field) ? change[field] : undefined;
      // เขียนเฉพาะช่องที่ส่งมา ค่าอื่นในสองช่อง JSON เป็นของงานอื่น
      await tx.query(
        `UPDATE pos.shops SET
           settings = settings || jsonb_strip_nulls(jsonb_build_object('discount_cap_bp', $2::int)),
           business_type = coalesce($3, business_type),
           modules = modules || jsonb_strip_nulls(jsonb_build_object(
             'queue', $4::boolean, 'tables', $5::boolean, 'service_charge_bp', $6::int))
         WHERE id = $1`,
        [
          shopId,
          sent('discountCapBp'),
          sent('businessType'),
          sent('usesQueue'),
          sent('usesTables'),
          sent('serviceChargeBp'),
        ],
      );
      const after = await readSettings(tx, shopId);
      const pick = (values: ShopSettings) =>
        Object.fromEntries(changed.map((field) => [COLUMNS[field], values[field]]));
      await audit(tx, {
        shopId,
        staffId,
        deviceId: request.identity.device?.deviceId,
        action: 'shop.update_settings',
        entity: 'shop',
        entityId: shopId,
        before: pick(before),
        after: pick(after),
      });
      return after;
    });
  });
}
