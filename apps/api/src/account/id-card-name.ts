import { type OwnerIdCardName, updateIdCardNameSchema } from '@pos/core';
import type { FastifyInstance } from 'fastify';
import type { ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { ownerOf } from './identity.ts';
import { auditOwner } from './phone-change.ts';
import { requireNotRecovering } from './recovery-store.ts';
import { parse } from './validate.ts';

export const addIdCardName = (
  tx: ShopTransaction,
  accountId: string,
  name: string,
  { fromSignup }: { fromSignup: boolean },
) =>
  tx.query(
    `INSERT INTO auth.id_card_names (id, account_id, name, from_signup)
     VALUES (uuidv7(), $1, $2, $3)`,
    [accountId, name, fromSignup],
  );

async function readName(tx: ShopTransaction, accountId: string): Promise<string | null> {
  const { rows } = await tx.query<{ name: string }>(
    `SELECT name FROM auth.id_card_names WHERE account_id = $1 AND retired_at IS NULL
     ORDER BY recorded_at DESC LIMIT 1`,
    [accountId],
  );
  return rows[0]?.name ?? null;
}

/** ชื่อเต็มช่วยคนที่ทำบัตรปลอม คนที่มีแค่ PIN จึงเห็นแค่พอรู้ว่าบันทึกไว้แล้ว */
const mask = (name: string) => `${[...name].slice(0, 3).join('')}•••`;

export function registerIdCardName(app: FastifyInstance, deps: AccountDeps): void {
  const { auth } = deps;

  app.get('/v1/owner-id-card-name', { config: { access: 'owner' } }, async (request) => {
    const { accountId, method } = ownerOf(request);
    const name = await auth.withAuth((tx) => readName(tx, accountId));
    return { name: name && method === 'pin' ? mask(name) : name } satisfies OwnerIdCardName;
  });

  // ชื่อนี้ใช้ตัดสินว่าใครเป็นเจ้าของ PIN อย่างเดียวจึงไม่พอ
  app.put('/v1/owner-id-card-name', { config: { access: 'owner-otp' } }, async (request) => {
    const { name } = parse(updateIdCardNameSchema, request.body);
    const { accountId, shopId } = ownerOf(request);
    await requireNotRecovering(auth, shopId);
    return auth.withAuth(async (tx): Promise<OwnerIdCardName> => {
      await tx.query('SELECT 1 FROM auth.accounts WHERE id = $1 FOR UPDATE', [accountId]);
      if ((await readName(tx, accountId)) === name) return { name };
      await addIdCardName(tx, accountId, name, { fromSignup: false });
      // ประวัติลบไม่ได้ จึงไม่เก็บชื่อ
      await auditOwner(tx, deps, accountId, {
        action: 'owner.update_id_card_name',
        deviceId: request.identity.device?.deviceId,
        isOwner: true,
      });
      return { name };
    });
  });
}
