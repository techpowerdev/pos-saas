import { type ShopTaxProfile, updateTaxProfileSchema } from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { audit } from './audit.ts';
import { ownerOf } from './identity.ts';
import { parse } from './validate.ts';

/** แถวที่ใช้อยู่วันนี้ตามเวลาของร้าน เลือกแบบเดียวกับ `findTaxProfile` ใน core */
export async function readTaxProfile(tx: ShopTransaction): Promise<ShopTaxProfile> {
  const { rows } = await tx.query<ShopTaxProfile>(
    `SELECT t.vat_registered AS "vatRegistered", t.tax_id AS "taxId"
     FROM pos.shop_tax_profiles t JOIN pos.shops s ON s.id = t.shop_id
     WHERE t.effective_from <= (clock_timestamp() AT TIME ZONE s.timezone)::date
     ORDER BY t.effective_from DESC, t.created_at DESC, t.id DESC LIMIT 1`,
  );
  const [profile] = rows;
  if (!profile) throw new Error('ร้านไม่มีข้อมูลภาษี');
  return profile;
}

/** ประวัติลบไม่ได้ และเลขอาจเป็นเลขบัตรประชาชน จึงเก็บแค่ 4 ตัวท้าย */
const auditDetails = (taxId: string | null) => ({ tax_id_end: taxId?.slice(-4) ?? null });

export function registerTaxProfile(app: FastifyInstance, { database }: AccountDeps): void {
  app.get('/v1/shop/tax-profile', { config: { access: 'owner' } }, (request) =>
    database.withShop(ownerOf(request).shopId, readTaxProfile),
  );

  // มีผลกับใบเสร็จทุกใบถัดไป PIN อย่างเดียวจึงไม่พอ
  app.put('/v1/shop/tax-profile', { config: { access: 'owner-otp' } }, (request) => {
    const { taxId } = parse(updateTaxProfileSchema, request.body);
    const { shopId, staffId } = ownerOf(request);
    return database.withShop(shopId, async (tx): Promise<ShopTaxProfile> => {
      // FOR UPDATE ชนกับงานอื่นที่เขียนประวัติ ซึ่งล็อกแถวร้านผ่าน foreign key แล้วรอกันเองได้
      await tx.query('SELECT 1 FROM pos.shops WHERE id = $1 FOR NO KEY UPDATE', [shopId]);
      const before = await readTaxProfile(tx);
      if (before.vatRegistered) {
        throw new AppError(409, 'vat_registered', 'ร้านที่จด VAT แก้เลขจากหน้านี้ไม่ได้');
      }
      if (before.taxId === taxId) return before;
      // now() คือเวลาก่อนรอล็อก และเครื่องเทียบเวลาแค่มิลลิวินาที แถวใหม่ต้องใหม่กว่าเดิมเสมอ
      await tx.query(
        `INSERT INTO pos.shop_tax_profiles
           (shop_id, id, effective_from, vat_registered, tax_id, created_at)
         SELECT id, uuidv7(), (clock_timestamp() AT TIME ZONE timezone)::date, false, $2,
           greatest(clock_timestamp(),
             (SELECT max(created_at) + interval '1 millisecond' FROM pos.shop_tax_profiles
              WHERE shop_id = $1))
         FROM pos.shops WHERE id = $1`,
        [shopId, taxId],
      );
      await audit(tx, {
        shopId,
        staffId,
        deviceId: request.identity.device?.deviceId,
        action: 'shop.update_tax_id',
        entity: 'shop',
        entityId: shopId,
        before: auditDetails(before.taxId),
        after: auditDetails(taxId),
      });
      return { vatRegistered: false, taxId };
    });
  });
}
