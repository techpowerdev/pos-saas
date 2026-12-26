import { readPromptpay, type ShopPromptpay, shopPromptpaySchema, toJsonNames } from '@pos/core';
import type { FastifyInstance } from 'fastify';
import type { AccountDeps } from './account.ts';
import { audit } from './audit.ts';
import { ownerOf } from './identity.ts';
import { requireNotRecovering } from './recovery-store.ts';
import { parse } from './validate.ts';

/** ประวัติลบไม่ได้ และเลขอาจเป็นเลขบัตรประชาชน จึงเก็บแค่ 4 ตัวท้าย */
const auditDetails = ({ promptpay }: ShopPromptpay) => ({
  id_end: promptpay?.id.slice(-4) ?? null,
});

export function registerPromptpay(app: FastifyInstance, { database, auth }: AccountDeps): void {
  app.get('/v1/shop/promptpay', { config: { access: 'owner' } }, (request) =>
    database.withShop(ownerOf(request).shopId, async (tx): Promise<ShopPromptpay> => {
      const { rows } = await tx.query<{ settings: unknown }>('SELECT settings FROM pos.shops');
      return { promptpay: readPromptpay(rows[0]?.settings) };
    }),
  );

  // เปลี่ยนแล้วเงินทุกบิลเข้าบัญชีใหม่ PIN อย่างเดียวจึงไม่พอ
  app.put('/v1/shop/promptpay', { config: { access: 'owner-otp' } }, async (request) => {
    const wanted = parse(shopPromptpaySchema, request.body);
    const { shopId, staffId } = ownerOf(request);
    await requireNotRecovering(auth, shopId);
    return database.withShop(shopId, async (tx): Promise<ShopPromptpay> => {
      // เหตุผลเดียวกับ shop-settings.ts
      const { rows } = await tx.query<{ settings: unknown }>(
        'SELECT settings FROM pos.shops WHERE id = $1 FOR NO KEY UPDATE',
        [shopId],
      );
      const before = { promptpay: readPromptpay(rows[0]?.settings) };
      if (JSON.stringify(before) === JSON.stringify(wanted)) return before;
      await tx.query('UPDATE pos.shops SET settings = settings || $2::jsonb WHERE id = $1', [
        shopId,
        JSON.stringify(toJsonNames(wanted)),
      ]);
      await audit(tx, {
        shopId,
        staffId,
        deviceId: request.identity.device?.deviceId,
        action: 'shop.update_promptpay',
        entity: 'shop',
        entityId: shopId,
        before: auditDetails(before),
        after: auditDetails(wanted),
      });
      return wanted;
    });
  });
}
