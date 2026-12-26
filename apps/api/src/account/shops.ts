import { type CreateShop, createShopSchema, hashPin } from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { audit } from './audit.ts';
import { addIdCardName } from './id-card-name.ts';
import { recordAcceptance, requireAcceptedEdition } from './legal.ts';
import { startTrial } from './membership-store.ts';
import { parse } from './validate.ts';

export function registerShops(app: FastifyInstance, deps: AccountDeps): void {
  const { database, auth, billing, trialDays, signupNeedsLegal } = deps;
  app.post('/v1/shops', { config: { access: 'account' } }, async (request, reply) => {
    const input = parse(createShopSchema, request.body);
    const { owner } = request.identity;
    if (!owner) throw new Error('access ต้องกันคำขอนี้แล้ว');
    const exists = new AppError(409, 'shop_exists', 'เบอร์นี้มีร้านอยู่แล้ว');
    if (owner.shop) throw exists;
    const { accountId } = owner;
    const pinHash = await hashPin(input.pin);

    const shopId = await auth.withAuth(async (tx) => {
      await tx.query(
        // บัญชีเปล่าอาจเพิ่งถูกปิด เพราะร้านอื่นเปลี่ยนมาใช้เบอร์นี้ (ADR A6-01)
        `INSERT INTO auth.shop_signups (account_id, shop_id)
         SELECT id, uuidv7() FROM auth.accounts WHERE id = $1 AND disabled_at IS NULL FOR SHARE
         ON CONFLICT (account_id) DO NOTHING`,
        [accountId],
      );
      const { rows } = await tx.query<{ shop_id: string }>(
        'SELECT shop_id FROM auth.shop_signups WHERE account_id = $1',
        [accountId],
      );
      if (!rows[0]) throw new AppError(401, 'owner_required', 'กรุณาเข้าใช้ใหม่');
      return rows[0].shop_id;
    });
    // ทำทีละคำขอต่อบัญชี คำขอที่มาพร้อมกันจึงรอ แล้วเห็นว่าร้านเปิดใช้แล้วและไม่เขียนทับ
    await auth.withAuth(async (tx) => {
      const lock = `shop:${accountId}`;
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lock]);
      const { rowCount } = await tx.query('SELECT 1 FROM auth.memberships WHERE account_id = $1', [
        accountId,
      ]);
      if (rowCount) throw exists;
      const edition = await requireAcceptedEdition(tx, input.legalEdition, signupNeedsLegal);
      const staffId = await database.withShop(shopId, (shopTx) =>
        createShop(shopTx, { shopId, accountId, pinHash, input }),
      );
      // ก่อนเจ้าของเข้าร้านได้ ถ้าล้มตรงนี้การสมัครซ้ำจะทำต่อ และได้ช่วงทดลองครั้งเดียว
      await billing.withBilling((billingTx) => startTrial(billingTx, shopId, trialDays));
      await tx.query(
        'INSERT INTO auth.memberships (account_id, shop_id, staff_id) VALUES ($1, $2, $3)',
        [accountId, shopId, staffId],
      );
      await addIdCardName(tx, accountId, input.idCardName, { fromSignup: true });
      if (edition !== null) {
        await recordAcceptance(tx, { shopId, accountId, ownerName: input.ownerName, edition });
      }
    });
    return reply.status(201).send({ id: shopId, name: input.name });
  });
}

type NewShop = { shopId: string; accountId: string; pinHash: string; input: CreateShop };

/** คืนรหัสพนักงานของเจ้าของ */
async function createShop(
  tx: ShopTransaction,
  { shopId, accountId, pinHash, input }: NewShop,
): Promise<string> {
  const created = await tx.query(
    `INSERT INTO pos.shops (id, name, business_type) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    [shopId, input.name, input.businessType],
  );
  if (created.rowCount === 0) return resumeShop(tx, pinHash, input);

  await addTaxProfile(tx, shopId, input);
  const { rows: branches } = await tx.query<{ id: string }>(
    `INSERT INTO pos.branches (shop_id, id, name, address)
     VALUES ($1, uuidv7(), 'สาขาหลัก', $2) RETURNING id`,
    [shopId, addressOf(input)],
  );
  await tx.query(
    `INSERT INTO pos.registers (shop_id, id, branch_id, code, name)
     VALUES ($1, uuidv7(), $2, '01', 'จุดคิดเงิน 1')`,
    [shopId, branches[0]?.id],
  );
  const { rows: staff } = await tx.query<{ id: string }>(
    `INSERT INTO pos.staff (shop_id, id, account_id, name, role, pin_hash)
     VALUES ($1, uuidv7(), $2, $3, 'owner', $4) RETURNING id`,
    [shopId, accountId, input.ownerName, pinHash],
  );
  const staffId = staff[0]?.id ?? '';
  await auditShop(tx, 'shop.create', shopId, staffId, input);
  return staffId;
}

const auditShop = (
  tx: ShopTransaction,
  action: 'shop.create' | 'shop.resume',
  shopId: string,
  staffId: string,
  { name, businessType, vat }: CreateShop,
) =>
  audit(tx, {
    shopId,
    staffId,
    action,
    entity: 'shop',
    entityId: shopId,
    after: { name, business_type: businessType, vat: vat.registered },
  });

/** ร้านถูกสร้างแล้วแต่ครั้งก่อนไปไม่ถึงปลายทาง ยังไม่มีใครเข้าใช้ได้ จึงใช้ข้อมูลที่กรอกล่าสุด */
async function resumeShop(
  tx: ShopTransaction,
  pinHash: string,
  input: CreateShop,
): Promise<string> {
  const { rows } = await tx.query<{ shop_id: string; id: string }>(
    `UPDATE pos.staff SET name = $1, pin_hash = $2 WHERE role = 'owner' RETURNING shop_id, id`,
    [input.ownerName, pinHash],
  );
  const owner = rows[0];
  if (!owner) throw new Error('ร้านไม่มีเจ้าของ');
  await tx.query('UPDATE pos.shops SET name = $1, business_type = $2', [
    input.name,
    input.businessType,
  ]);
  await addTaxProfile(tx, owner.shop_id, input);
  await tx.query('UPDATE pos.branches SET address = $1', [addressOf(input)]);
  await auditShop(tx, 'shop.resume', owner.shop_id, owner.id, input);
  return owner.id;
}

const addressOf = ({ vat }: CreateShop) => (vat.registered ? vat.address : null);

/** ข้อมูลภาษีแก้ย้อนไม่ได้ จึงเพิ่มแถวเฉพาะเมื่อค่าเปลี่ยน ถ้าวันเริ่มใช้ตรงกันให้ถือแถวที่ id มากกว่า */
async function addTaxProfile(tx: ShopTransaction, shopId: string, { vat }: CreateShop) {
  const details = vat.registered
    ? vat
    : { legalName: null, taxId: vat.taxId ?? null, address: null };
  await tx.query(
    `INSERT INTO pos.shop_tax_profiles
       (shop_id, id, effective_from, vat_registered, legal_name, tax_id, address)
     SELECT id, uuidv7(), (now() AT TIME ZONE timezone)::date, $2, $3, $4, $5
     FROM pos.shops WHERE id = $1
       AND NOT EXISTS (
         SELECT 1 FROM (
           SELECT * FROM pos.shop_tax_profiles WHERE shop_id = $1
           ORDER BY effective_from DESC, id DESC LIMIT 1) AS latest
         WHERE (latest.vat_registered, latest.legal_name, latest.tax_id, latest.address)
           IS NOT DISTINCT FROM ($2::boolean, $3::text, $4::text, $5::text))`,
    [shopId, vat.registered, details.legalName, details.taxId, details.address],
  );
}
