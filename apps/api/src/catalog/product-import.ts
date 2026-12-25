import {
  createProductMatcher,
  type ImportResult,
  MAX_CATEGORIES,
  MAX_PRODUCTS,
  nameKey,
  type ProductImport,
  productImportSchema,
} from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { ownerOf, parse } from '../account/index.ts';
import { AppError, type Database, type ShopTransaction } from '../platform/index.ts';
import { addCategories, readCategories } from './categories.ts';
import { type CatalogEdit, editCatalog } from './edit.ts';
import { addModifierGroups, readModifierGroups } from './modifier-groups.ts';
import { readProducts } from './products.ts';
import { readBranchId } from './stock.ts';

/** 5,000 สินค้าที่กรอกทุกช่องยาวตามปกติไม่ถึงครึ่งของเพดานนี้ */
const BODY_LIMIT_BYTES = 4 * 1024 * 1024;

const conflict = () =>
  new AppError(
    409,
    'import_conflict',
    'มีคนแก้สินค้าหรือหมวดก่อนคุณกดนำเข้า ยังไม่มีอะไรถูกบันทึก กรุณาตรวจอีกครั้ง',
  );

/** ผลของชุดที่เคยบันทึกแล้ว `null` คือยังไม่เคย */
async function readSent(
  tx: ShopTransaction,
  { id, products }: ProductImport,
): Promise<ImportResult | null> {
  const { rowCount } = await tx.query('SELECT 1 FROM pos.products WHERE id = ANY($1) LIMIT 1', [
    products.map((product) => product.id),
  ]);
  if (rowCount === 0) return null;
  const { rows } = await tx.query<ImportResult>(
    `SELECT (after->>'product_count')::int AS "productCount" FROM pos.audit_logs
     WHERE action = 'product.import' AND entity_id = $1`,
    [id],
  );
  // รหัสสินค้านี้มีอยู่แล้วแต่ไม่ได้มาจากชุดนี้
  if (!rows[0]) throw conflict();
  return rows[0];
}

/** รายการที่แอปตรวจไว้ต้องยังไม่ชนกับที่คนอื่นเพิ่มหรือเลิกใช้หลังจากนั้น */
async function requireNoConflict(
  tx: ShopTransaction,
  { categories, modifierGroups, products }: ProductImport,
): Promise<void> {
  const currentCategories = await readCategories(tx);
  const currentProducts = await readProducts(tx, null);
  if (
    currentProducts.length + products.length > MAX_PRODUCTS ||
    currentCategories.length + categories.length > MAX_CATEGORIES
  ) {
    const limit = MAX_PRODUCTS.toLocaleString('en-US');
    throw new AppError(
      409,
      'catalog_full',
      `มีสินค้าที่ขายอยู่ได้ไม่เกิน ${limit} ตัว และหมวดไม่เกิน ${MAX_CATEGORIES} หมวด`,
    );
  }

  const names = new Set(currentCategories.map(({ name }) => nameKey(name)));
  if (categories.some(({ name }) => names.has(nameKey(name)))) throw conflict();
  const { rowCount } = await tx.query('SELECT 1 FROM pos.categories WHERE id = ANY($1) LIMIT 1', [
    categories.map(({ id }) => id),
  ]);
  if (rowCount) throw conflict();
  const { rowCount: knownGroups } = await tx.query(
    'SELECT 1 FROM pos.modifier_groups WHERE id = ANY($1) LIMIT 1',
    [modifierGroups.map(({ id }) => id)],
  );
  if (knownGroups) throw conflict();

  const usable = new Set([...currentCategories, ...categories].map(({ id }) => id.toLowerCase()));
  const usableGroups = new Set(
    [...(await readModifierGroups(tx)), ...modifierGroups].map(({ id }) => id),
  );
  const matcher = createProductMatcher();
  for (const product of currentProducts) matcher.add(product);
  for (const product of products) {
    if (product.categoryId && !usable.has(product.categoryId.toLowerCase())) throw conflict();
    if (product.modifierGroupIds.some((id) => !usableGroups.has(id))) throw conflict();
    if (matcher.find(product)) throw conflict();
  }
}

/** เขียนเป็นชุด เพราะ 5,000 ตัวทีละคำสั่งช้าเกินไป */
async function saveProducts({ tx, shopId }: CatalogEdit, rows: string): Promise<void> {
  await tx.query(
    `INSERT INTO pos.products (shop_id, id, name, category_id, sku, price_satang, sell_by,
       unit_name, tax_category, track_stock)
     SELECT $1, id, name, "categoryId", sku, "priceSatang", "sellBy", "unitName", "taxCategory",
       "trackStock"
     FROM jsonb_to_recordset($2::jsonb) AS r (id uuid, name text, "categoryId" uuid, sku text,
       "priceSatang" bigint, "sellBy" text, "unitName" text, "taxCategory" text,
       "trackStock" boolean)`,
    [shopId, rows],
  );
  await tx.query(
    `INSERT INTO pos.product_barcodes (shop_id, id, product_id, barcode)
     SELECT $1, uuidv7(), r.id, b.code
     FROM ROWS FROM (jsonb_to_recordset($2::jsonb) AS (id uuid, barcodes text[]))
       WITH ORDINALITY AS r (id, barcodes, line),
       unnest(r.barcodes) WITH ORDINALITY AS b (code, position)
     ORDER BY r.line, b.position`,
    [shopId, rows],
  );
  await tx.query(
    `INSERT INTO pos.product_costs (shop_id, product_id, effective_from, cost_satang)
     SELECT $1, id, clock_timestamp(), "costSatang"
     FROM jsonb_to_recordset($2::jsonb) AS r (id uuid, "costSatang" bigint)
     WHERE "costSatang" IS NOT NULL`,
    [shopId, rows],
  );
  await tx.query(
    `INSERT INTO pos.product_modifier_groups (shop_id, product_id, group_id, sort_order)
     SELECT $1, r.id, g.id, g.position
     FROM jsonb_to_recordset($2::jsonb) AS r (id uuid, "modifierGroupIds" uuid[]),
       unnest(r."modifierGroupIds") WITH ORDINALITY AS g (id, position)`,
    [shopId, rows],
  );
}

type Opening = { importId: string; branchId: string; staffId: string };

/** ต้นเหตุของยอดตั้งต้นคือการนำเข้าครั้งนี้ และลำดับในชุด ฐานข้อมูลไม่รับรายการที่เป็น 0 */
async function saveOpeningStock(
  { tx, shopId }: CatalogEdit,
  { importId, branchId, staffId }: Opening,
  rows: string,
): Promise<void> {
  await tx.query(
    `INSERT INTO pos.stock_movements
       (shop_id, id, branch_id, product_id, delta_milli, reason, source_id, source_line,
        unit_cost_satang, staff_id, occurred_at)
     SELECT $1, uuidv7(), $3, id, opening, 'opening', $4, line, cost, $5, clock_timestamp()
     FROM ROWS FROM (jsonb_to_recordset($2::jsonb)
         AS (id uuid, "openingMilli" bigint, "costSatang" bigint))
       WITH ORDINALITY AS r (id, opening, cost, line)
     WHERE opening > 0`,
    [shopId, rows, branchId, importId, staffId],
  );
}

export function registerProductImport(app: FastifyInstance, database: Database): void {
  app.post(
    '/v1/product-imports',
    { config: { access: 'owner' }, bodyLimit: BODY_LIMIT_BYTES },
    async (request, reply) => {
      const sent = parse(productImportSchema, request.body);
      const { id, source, categories, modifierGroups, products } = sent;
      const result = await editCatalog(
        database,
        request,
        async (edit): Promise<ImportResult> => {
          const { tx, record } = edit;
          const saved = await readSent(tx, sent);
          if (saved) return saved;
          await requireNoConflict(tx, sent);

          const rows = JSON.stringify(products);
          await addCategories(edit, categories);
          await addModifierGroups(edit, modifierGroups);
          await saveProducts(edit, rows);
          const branchId = await readBranchId(tx, request);
          const { staffId } = ownerOf(request);
          await saveOpeningStock(edit, { importId: id, branchId, staffId }, rows);
          await record({
            action: 'import',
            entity: 'product',
            id,
            after: {
              source,
              product_count: products.length,
              category_names: categories.map(({ name }) => name),
              modifier_group_names: modifierGroups.map(({ name }) => name),
              opening_count: products.filter(({ openingMilli }) => openingMilli).length,
            },
          });
          return { productCount: products.length };
        },
        { heavy: true },
      );
      return reply.status(201).send(result);
    },
  );
}
