import {
  type CatalogCategory,
  categoryOrderSchema,
  createCategorySchema,
  MAX_CATEGORIES,
  updateCategorySchema,
} from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { parse } from '../account/index.ts';
import { AppError, type Database, type ShopTransaction } from '../platform/index.ts';
import { type CatalogEdit, editCatalog, idParams } from './edit.ts';

type CategoryRow = CatalogCategory & { sortOrder: number };

const categoryNotFound = () =>
  new AppError(404, 'category_not_found', 'หมวดนี้เลิกใช้แล้ว กรุณาเลือกหมวดใหม่');
const categoryChanged = () =>
  new AppError(409, 'category_changed', 'มีคนแก้หมวดก่อนคุณ กรุณาตรวจค่าล่าสุดแล้วลองใหม่');

/** หมวดที่ยังใช้อยู่ตามลำดับที่แสดง */
async function readRows(tx: ShopTransaction): Promise<CategoryRow[]> {
  const { rows } = await tx.query<CategoryRow>(
    `SELECT id, rev::float8 AS rev, name, sort_order AS "sortOrder" FROM pos.categories
     WHERE archived_at IS NULL ORDER BY sort_order, id`,
  );
  return rows;
}

const visible = ({ id, rev, name }: CategoryRow): CatalogCategory => ({ id, rev, name });
export const readCategories = async (tx: ShopTransaction) => (await readRows(tx)).map(visible);

export async function requireCategory(tx: ShopTransaction, id: string): Promise<void> {
  const { rowCount } = await tx.query(
    'SELECT 1 FROM pos.categories WHERE id = $1 AND archived_at IS NULL',
    [id],
  );
  if (rowCount === 0) throw categoryNotFound();
}

/** ต่อท้ายหมวดเดิมตามลำดับที่ให้มา ผู้เรียกตรวจเพดานและชื่อแล้ว */
export async function addCategories(
  { tx, shopId }: CatalogEdit,
  categories: readonly Pick<CatalogCategory, 'id' | 'name'>[],
): Promise<void> {
  if (categories.length === 0) return;
  const last = (await readRows(tx)).at(-1)?.sortOrder ?? -1;
  await tx.query(
    `INSERT INTO pos.categories (shop_id, id, name, sort_order)
     SELECT $1, id, name, $4 + position
     FROM unnest($2::uuid[], $3::text[]) WITH ORDINALITY AS added (id, name, position)`,
    [shopId, categories.map(({ id }) => id), categories.map(({ name }) => name), last],
  );
}

export function registerCategories(app: FastifyInstance, database: Database): void {
  app.post('/v1/categories', { config: { access: 'owner' } }, async (request, reply) => {
    const { id, name } = parse(createCategorySchema, request.body);
    const category = await editCatalog(database, request, async ({ tx, shopId, record }) => {
      const { rows } = await tx.query<CatalogCategory & { archived: boolean }>(
        `SELECT id, rev::float8 AS rev, name, archived_at IS NOT NULL AS archived
         FROM pos.categories WHERE id = $1`,
        [id],
      );
      const [sent] = rows;
      if (sent?.archived) throw categoryNotFound();
      if (sent) return { id, rev: sent.rev, name: sent.name };

      const current = await readRows(tx);
      if (current.length >= MAX_CATEGORIES) {
        throw new AppError(409, 'catalog_full', `มีหมวดได้ไม่เกิน ${MAX_CATEGORIES} หมวด`);
      }
      const { rows: added } = await tx.query<CatalogCategory>(
        `INSERT INTO pos.categories (shop_id, id, name, sort_order) VALUES ($1, $2, $3, $4)
         RETURNING id, rev::float8 AS rev, name`,
        [shopId, id, name, (current.at(-1)?.sortOrder ?? -1) + 1],
      );
      await record({ action: 'create', entity: 'category', id, after: { name } });
      return added[0];
    });
    return reply.status(201).send(category);
  });

  app.patch('/v1/categories/:id', { config: { access: 'owner' } }, async (request) => {
    const { id } = parse(idParams, request.params);
    const change = parse(updateCategorySchema, request.body);
    return editCatalog(database, request, async ({ tx, record }) => {
      const before = (await readRows(tx)).find((category) => category.id === id.toLowerCase());
      if (!before) throw categoryNotFound();
      if (before.rev !== change.rev) throw categoryChanged();

      if ('archived' in change) {
        const { rowCount } = await tx.query(
          'UPDATE pos.products SET category_id = NULL, updated_at = now() WHERE category_id = $1 AND archived_at IS NULL',
          [id],
        );
        await tx.query('UPDATE pos.categories SET archived_at = now() WHERE id = $1', [id]);
        await record({
          action: 'archive',
          entity: 'category',
          id,
          before: { name: before.name },
          after: { uncategorized_products: rowCount },
        });
        return visible(before);
      }
      const { name } = change;
      if (name === before.name) return visible(before);
      const { rows } = await tx.query<CatalogCategory>(
        `UPDATE pos.categories SET name = $2 WHERE id = $1 RETURNING id, rev::float8 AS rev, name`,
        [id, name],
      );
      await record({
        action: 'update',
        entity: 'category',
        id,
        before: { name: before.name },
        after: { name },
      });
      return rows[0];
    });
  });

  app.put('/v1/categories/order', { config: { access: 'owner' } }, async (request) => {
    const { ids } = parse(categoryOrderSchema, request.body);
    const categories = await editCatalog(database, request, async ({ tx, record }) => {
      const current = await readRows(tx);
      const position = new Map(ids.map((id, index) => [id.toLowerCase(), index]));
      const isSameSet =
        ids.length === current.length &&
        position.size === current.length &&
        current.every(({ id }) => position.has(id));
      if (!isSameSet) throw categoryChanged();

      for (const { id, name, sortOrder } of current) {
        const next = position.get(id) ?? sortOrder;
        if (next === sortOrder) continue;
        await tx.query('UPDATE pos.categories SET sort_order = $2 WHERE id = $1', [id, next]);
        await record({
          action: 'update',
          entity: 'category',
          id,
          before: { name, sort_order: sortOrder },
          after: { sort_order: next },
        });
      }
      return readCategories(tx);
    });
    return { categories };
  });
}
