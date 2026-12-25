import {
  type CatalogModifierGroup,
  createModifierGroupSchema,
  MAX_MODIFIER_GROUPS,
  type ModifierGroupValues,
  updateModifierGroupSchema,
} from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { ownerOf, parse } from '../account/index.ts';
import { AppError, type Database, type ShopTransaction } from '../platform/index.ts';
import { type CatalogEdit, editCatalog, idParams } from './edit.ts';

const groupNotFound = () =>
  new AppError(404, 'modifier_group_not_found', 'กลุ่มตัวเลือกนี้เลิกใช้แล้ว กรุณาเอาออกหรือเลือกกลุ่มใหม่');

/** กลุ่มที่ยังใช้อยู่ตามลำดับที่เพิ่ม ถ้าไม่ระบุ `id` จะอ่านทั้งร้าน */
export async function readModifierGroups(
  tx: ShopTransaction,
  id: string | null = null,
): Promise<CatalogModifierGroup[]> {
  const { rows } = await tx.query<CatalogModifierGroup>(
    `SELECT g.id, g.rev::float8 AS rev, g.name, g.min_select AS "minSelect",
            g.max_select AS "maxSelect", coalesce(m.items, '[]') AS modifiers
     FROM pos.modifier_groups g
     LEFT JOIN (SELECT group_id, jsonb_agg(jsonb_build_object(
                  'id', id, 'name', name, 'priceSatang', price_satang,
                  'isDefault', is_default, 'isAvailable', is_available
                ) ORDER BY sort_order, id) AS items
                FROM pos.modifiers WHERE archived_at IS NULL
                GROUP BY group_id) m ON m.group_id = g.id
     WHERE g.archived_at IS NULL AND ($1::uuid IS NULL OR g.id = $1)
     ORDER BY g.sort_order, g.id`,
    [id],
  );
  return rows;
}

async function readGroup(tx: ShopTransaction, id: string): Promise<CatalogModifierGroup> {
  const [group] = await readModifierGroups(tx, id);
  if (!group) throw groupNotFound();
  return group;
}

export async function requireModifierGroups(tx: ShopTransaction, ids: string[]): Promise<void> {
  const { rowCount } = await tx.query(
    'SELECT 1 FROM pos.modifier_groups WHERE id = ANY($1) AND archived_at IS NULL',
    [ids],
  );
  if (rowCount !== ids.length) throw groupNotFound();
}

type Modifiers = ModifierGroupValues['modifiers'];

/** ให้ตัวเลือกของกลุ่มตรงกับที่กำหนด เขียนเฉพาะแถวที่เปลี่ยน เครื่องขายจึงดึงเท่าที่จำเป็น */
async function saveModifiers({ tx, shopId }: CatalogEdit, groupId: string, modifiers: Modifiers) {
  const ids = modifiers.map(({ id }) => id);
  const { rowCount: foreign } = await tx.query(
    'SELECT 1 FROM pos.modifiers WHERE id = ANY($1) AND group_id <> $2 LIMIT 1',
    [ids, groupId],
  );
  if (foreign) throw new AppError(400, 'bad_request', 'มีตัวเลือกที่เป็นของกลุ่มอื่น');
  await tx.query(
    `UPDATE pos.modifiers SET archived_at = now()
     WHERE group_id = $1 AND archived_at IS NULL AND id <> ALL($2)`,
    [groupId, ids],
  );
  await tx.query(
    `INSERT INTO pos.modifiers AS saved
       (shop_id, id, group_id, name, price_satang, is_default, is_available, sort_order)
     SELECT $1, id, $2, name, "priceSatang", "isDefault", "isAvailable", position
     FROM ROWS FROM (jsonb_to_recordset($3::jsonb) AS (
       id uuid, name text, "priceSatang" bigint, "isDefault" boolean, "isAvailable" boolean
     )) WITH ORDINALITY AS wanted
       (id, name, "priceSatang", "isDefault", "isAvailable", position)
     ON CONFLICT (shop_id, id) DO UPDATE SET
       name = excluded.name, price_satang = excluded.price_satang,
       is_default = excluded.is_default, is_available = excluded.is_available,
       sort_order = excluded.sort_order, archived_at = NULL
     WHERE (saved.name, saved.price_satang, saved.is_default, saved.is_available,
            saved.sort_order, saved.archived_at)
       IS DISTINCT FROM (excluded.name, excluded.price_satang, excluded.is_default,
            excluded.is_available, excluded.sort_order, NULL)`,
    [shopId, groupId, JSON.stringify(modifiers)],
  );
}

/** ต่อท้ายกลุ่มเดิมตามลำดับที่ให้มา */
export async function addModifierGroups(
  edit: CatalogEdit,
  groups: readonly (ModifierGroupValues & { id: string })[],
): Promise<void> {
  if (groups.length === 0) return;
  const { tx, shopId } = edit;
  const { rows } = await tx.query<{ total: number; last: number }>(
    `SELECT count(*) FILTER (WHERE archived_at IS NULL)::int AS total,
            coalesce(max(sort_order), 0) AS last FROM pos.modifier_groups`,
  );
  const { total = 0, last = 0 } = rows[0] ?? {};
  if (total + groups.length > MAX_MODIFIER_GROUPS) {
    throw new AppError(409, 'catalog_full', `มีกลุ่มตัวเลือกได้ไม่เกิน ${MAX_MODIFIER_GROUPS} กลุ่ม`);
  }
  for (const [index, { id, name, minSelect, maxSelect, modifiers }] of groups.entries()) {
    await tx.query(
      `INSERT INTO pos.modifier_groups (shop_id, id, name, min_select, max_select, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [shopId, id, name, minSelect, maxSelect, last + 1 + index],
    );
    await saveModifiers(edit, id, modifiers);
  }
}

const forAudit = ({ name, minSelect, maxSelect, modifiers }: ModifierGroupValues) => ({
  name,
  min_select: minSelect,
  max_select: maxSelect,
  modifiers: modifiers.map((item) => ({
    id: item.id,
    name: item.name,
    price_satang: item.priceSatang,
    is_default: item.isDefault,
    is_available: item.isAvailable,
  })),
});

export function registerModifierGroups(app: FastifyInstance, database: Database): void {
  app.get('/v1/modifier-groups/:id', { config: { access: 'owner' } }, (request) => {
    const { id } = parse(idParams, request.params);
    return database.withShop(ownerOf(request).shopId, (tx) => readGroup(tx, id));
  });

  app.post('/v1/modifier-groups', { config: { access: 'owner' } }, async (request, reply) => {
    const { id, ...values } = parse(createModifierGroupSchema, request.body);
    const group = await editCatalog(database, request, async (edit) => {
      const { tx, record } = edit;
      const sent = await tx.query('SELECT 1 FROM pos.modifier_groups WHERE id = $1', [id]);
      if (sent.rowCount) return readGroup(tx, id);

      await addModifierGroups(edit, [{ id, ...values }]);
      await record({ action: 'create', entity: 'modifier_group', id, after: forAudit(values) });
      return readGroup(tx, id);
    });
    return reply.status(201).send(group);
  });

  app.patch('/v1/modifier-groups/:id', { config: { access: 'owner' } }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { rev, ...change } = parse(updateModifierGroupSchema, request.body);
    return editCatalog(database, request, async (edit) => {
      const { tx, record } = edit;
      const group = await readGroup(tx, id);
      if (group.rev !== rev) {
        throw new AppError(409, 'modifier_group_changed', 'มีคนแก้กลุ่มตัวเลือกนี้ก่อนคุณบันทึก');
      }

      if ('archived' in change) {
        const { rowCount: products } = await tx.query(
          `SELECT 1 FROM pos.product_modifier_groups l
           JOIN pos.products p ON p.shop_id = l.shop_id AND p.id = l.product_id
           WHERE l.group_id = $1 AND l.archived_at IS NULL AND p.archived_at IS NULL`,
          [id],
        );
        if (products !== change.affectedProducts) {
          throw new AppError(
            409,
            'modifier_group_uses_changed',
            `ตอนนี้กลุ่มนี้ใช้กับ ${products} เมนู ตรวจแล้วกดเลิกใช้อีกครั้ง`,
          );
        }
        for (const [table, key] of [
          ['product_modifier_groups', 'group_id'],
          ['modifiers', 'group_id'],
          ['modifier_groups', 'id'],
        ]) {
          await tx.query(
            `UPDATE pos.${table} SET archived_at = now() WHERE ${key} = $1 AND archived_at IS NULL`,
            [id],
          );
        }
        await record({
          action: 'archive',
          entity: 'modifier_group',
          id,
          before: { name: group.name },
          after: { affected_products: products },
        });
        return group;
      }

      const before = forAudit(group);
      const after = forAudit(change);
      const changed = (Object.keys(after) as (keyof typeof after)[]).filter(
        (field) => JSON.stringify(after[field]) !== JSON.stringify(before[field]),
      );
      if (changed.length === 0) return group;
      // เขียนแถวกลุ่มเสมอ แม้เปลี่ยนแค่ตัวเลือก `rev` จึงบอกได้ว่ามีการแก้
      await tx.query(
        'UPDATE pos.modifier_groups SET name = $2, min_select = $3, max_select = $4 WHERE id = $1',
        [id, change.name, change.minSelect, change.maxSelect],
      );
      if (changed.includes('modifiers')) await saveModifiers(edit, id, change.modifiers);
      const pick = (values: typeof after) =>
        Object.fromEntries(changed.map((field) => [field, values[field]]));
      await record({
        action: 'update',
        entity: 'modifier_group',
        id,
        before: { name: before.name, ...pick(before) },
        after: pick(after),
      });
      return readGroup(tx, id);
    });
  });
}
