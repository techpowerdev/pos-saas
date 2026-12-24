import { type CreateShop, createShopSchema, hashPin } from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { audit } from './audit.ts';
import { parse } from './validate.ts';

export function registerShops(app: FastifyInstance, { database, auth }: AccountDeps): void {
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
        `INSERT INTO auth.shop_signups (account_id, shop_id) VALUES ($1, uuidv7())
         ON CONFLICT (account_id) DO NOTHING`,
        [accountId],
      );
      const { rows } = await tx.query<{ shop_id: string }>(
        'SELECT shop_id FROM auth.shop_signups WHERE account_id = $1',
        [accountId],
      );
      return rows[0]?.shop_id ?? '';
    });
    const staffId = await database.withShop(shopId, (tx) =>
      createShop(tx, { shopId, accountId, pinHash, input }),
    );
    await auth.withAuth((tx) =>
      tx.query(
        `INSERT INTO auth.memberships (account_id, shop_id, staff_id) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [accountId, shopId, staffId],
      ),
    );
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
    [shopId, input.name, input.business_type],
  );
  if (created.rowCount === 0) return resumeShop(tx, pinHash, input);

  await addTaxProfile(tx, shopId, input);
  const { rows: branches } = await tx.query<{ id: string }>(
    `INSERT INTO pos.branches (shop_id, id, name, address)
     VALUES ($1, uuidv7(), 'สาขาหลัก', $2) RETURNING id`,
    [shopId, input.vat.registered ? input.vat.address : null],
  );
  await tx.query(
    `INSERT INTO pos.registers (shop_id, id, branch_id, code, name)
     VALUES ($1, uuidv7(), $2, '01', 'จุดคิดเงิน 1')`,
    [shopId, branches[0]?.id],
  );
  const { rows: staff } = await tx.query<{ id: string }>(
    `INSERT INTO pos.staff (shop_id, id, account_id, name, role, pin_hash)
     VALUES ($1, uuidv7(), $2, $3, 'owner', $4) RETURNING id`,
    [shopId, accountId, input.owner_name, pinHash],
  );
  const staffId = staff[0]?.id ?? '';
  await audit(tx, {
    shopId,
    staffId,
    action: 'shop.create',
    entity: 'shop',
    entityId: shopId,
    after: { name: input.name, business_type: input.business_type, vat: input.vat.registered },
  });
  return staffId;
}

/** ร้านถูกสร้างแล้วแต่ครั้งก่อนไปไม่ถึงปลายทาง ยังไม่มีใครเข้าใช้ได้ จึงใช้ข้อมูลที่กรอกล่าสุด */
async function resumeShop(
  tx: ShopTransaction,
  pinHash: string,
  input: CreateShop,
): Promise<string> {
  const { rows } = await tx.query<{ shop_id: string; id: string }>(
    `UPDATE pos.staff SET name = $1, pin_hash = $2 WHERE role = 'owner' RETURNING shop_id, id`,
    [input.owner_name, pinHash],
  );
  const owner = rows[0];
  if (!owner) throw new Error('ร้านไม่มีเจ้าของ');
  await tx.query('UPDATE pos.shops SET name = $1, business_type = $2', [
    input.name,
    input.business_type,
  ]);
  await addTaxProfile(tx, owner.shop_id, input);
  return owner.id;
}

async function addTaxProfile(tx: ShopTransaction, shopId: string, { vat }: CreateShop) {
  const details = vat.registered ? vat : { legal_name: null, tax_id: null, address: null };
  await tx.query(
    `INSERT INTO pos.shop_tax_profiles
       (shop_id, id, effective_from, vat_registered, legal_name, tax_id, address)
     SELECT id, uuidv7(), (now() AT TIME ZONE timezone)::date, $2, $3, $4, $5
     FROM pos.shops WHERE id = $1`,
    [shopId, vat.registered, details.legal_name, details.tax_id, details.address],
  );
}
