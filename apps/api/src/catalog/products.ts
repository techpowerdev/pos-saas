import {
  type Catalog,
  type CatalogProduct,
  createProductSchema,
  MAX_PRODUCTS,
  otherBarcodeForm,
  type ProductValues,
  updateProductSchema,
} from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { ownerOf, parse } from '../account/index.ts';
import { AppError, type Database, type ShopTransaction } from '../platform/index.ts';
import { readCategories, requireCategory } from './categories.ts';
import { type CatalogEdit, editCatalog, idParams } from './edit.ts';
import { readModifierGroups, requireModifierGroups } from './modifier-groups.ts';

type Amounts = 'rev' | 'priceSatang' | 'costSatang' | 'lowStockMilli' | 'onHandMilli';
type ProductRow = Omit<CatalogProduct, Amounts> & {
  // PostgreSQL ส่ง bigint มาเป็นข้อความ
  rev: string;
  priceSatang: string;
  costSatang: string | null;
  lowStockMilli: string | null;
  onHandMilli: string;
};

const productNotFound = () => new AppError(404, 'product_not_found', 'สินค้านี้เลิกขายแล้ว');

/** สินค้าที่ยังขาย ถ้าไม่ระบุ `id` จะอ่านทั้งร้าน */
export async function readProducts(
  tx: ShopTransaction,
  id: string | null,
): Promise<CatalogProduct[]> {
  // หลังนำเข้าชุดใหญ่ PostgreSQL ยังไม่รู้ว่าร้านมีหลายพันตัว ถ้าปล่อยให้เลือกเองจะวนเทียบทีละคู่จนหมดเวลา
  if (id === null) await tx.query('SET LOCAL enable_nestloop = off');
  const { rows } = await tx.query<ProductRow>(
    `SELECT p.id, p.rev, p.name, p.category_id AS "categoryId", p.sku,
            p.price_satang AS "priceSatang", c.cost_satang AS "costSatang",
            p.sell_by AS "sellBy", p.unit_name AS "unitName", p.tax_category AS "taxCategory",
            p.track_stock AS "trackStock", p.low_stock_milli AS "lowStockMilli",
            p.is_available AS "isAvailable", coalesce(s.on_hand, 0) AS "onHandMilli",
            coalesce(b.barcodes, '{}') AS barcodes, coalesce(g.ids, '{}') AS "modifierGroupIds"
     FROM pos.products p
     LEFT JOIN (SELECT DISTINCT ON (product_id) product_id, cost_satang FROM pos.product_costs
                WHERE $1::uuid IS NULL OR product_id = $1
                ORDER BY product_id, effective_from DESC) c ON c.product_id = p.id
     LEFT JOIN (SELECT product_id, array_agg(barcode ORDER BY id) AS barcodes
                FROM pos.product_barcodes
                WHERE archived_at IS NULL AND ($1::uuid IS NULL OR product_id = $1)
                GROUP BY product_id) b ON b.product_id = p.id
     LEFT JOIN (SELECT product_id, array_agg(group_id ORDER BY sort_order, group_id) AS ids
                FROM pos.product_modifier_groups
                WHERE archived_at IS NULL AND ($1::uuid IS NULL OR product_id = $1)
                GROUP BY product_id) g ON g.product_id = p.id
     LEFT JOIN (SELECT product_id, sum(on_hand_milli) AS on_hand FROM pos.stock_balances
                WHERE $1::uuid IS NULL OR product_id = $1
                GROUP BY product_id) s ON s.product_id = p.id
     WHERE p.archived_at IS NULL AND ($1::uuid IS NULL OR p.id = $1)
     ORDER BY p.id`,
    [id],
  );
  if (id === null) await tx.query('SET LOCAL enable_nestloop = DEFAULT');
  return rows.map((row) => ({
    ...row,
    rev: Number(row.rev),
    priceSatang: Number(row.priceSatang),
    costSatang: row.costSatang === null ? null : Number(row.costSatang),
    lowStockMilli: row.lowStockMilli === null ? null : Number(row.lowStockMilli),
    onHandMilli: Number(row.onHandMilli),
  }));
}

async function readProduct(tx: ShopTransaction, id: string): Promise<CatalogProduct> {
  const [product] = await readProducts(tx, id);
  if (!product) throw productNotFound();
  return product;
}

/** ถ้าวันเริ่มใช้ตรงกันให้ถือแถวที่บันทึกล่าสุด เหมือนที่เครื่องขายใช้ตอนคิดเงิน */
async function isVatRegistered(tx: ShopTransaction): Promise<boolean> {
  const { rows } = await tx.query<{ registered: boolean }>(
    `SELECT t.vat_registered AS registered
     FROM pos.shop_tax_profiles t JOIN pos.shops s ON s.id = t.shop_id
     WHERE t.effective_from <= (now() AT TIME ZONE s.timezone)::date
     ORDER BY t.effective_from DESC, t.created_at DESC, t.id DESC LIMIT 1`,
  );
  return rows[0]?.registered ?? false;
}

/** ค่าที่อ้างถึงแถวอื่นต้องใช้ได้ และเลขที่ห้ามซ้ำต้องยังว่าง */
async function checkReferences(
  tx: ShopTransaction,
  productId: string,
  { categoryId, sku, barcodes, modifierGroupIds }: Partial<ProductValues>,
): Promise<void> {
  if (modifierGroupIds?.length) await requireModifierGroups(tx, modifierGroupIds);
  if (categoryId) await requireCategory(tx, categoryId);
  if (sku) {
    const { rows } = await tx.query<{ name: string }>(
      'SELECT name FROM pos.products WHERE sku = $1 AND id <> $2 AND archived_at IS NULL',
      [sku, productId],
    );
    if (rows[0]) {
      throw new AppError(409, 'sku_taken', `รหัสสินค้า ${sku} ใช้กับ “${rows[0].name}” อยู่แล้ว`);
    }
  }
  if (barcodes?.length) {
    // หน้าขายถือว่าสองรูปแบบนี้เป็นเลขเดียวกัน จึงให้คนละสินค้าใช้ไม่ได้
    const codes = barcodes.flatMap((code) => [code, otherBarcodeForm(code) ?? code]);
    const { rows } = await tx.query<{ barcode: string; name: string }>(
      `SELECT b.barcode, p.name FROM pos.product_barcodes b
       JOIN pos.products p ON p.shop_id = b.shop_id AND p.id = b.product_id
       WHERE b.barcode = ANY($1) AND b.product_id <> $2 AND b.archived_at IS NULL LIMIT 1`,
      [codes, productId],
    );
    if (rows[0]) {
      const { barcode, name } = rows[0];
      throw new AppError(409, 'barcode_taken', `บาร์โค้ด ${barcode} ใช้กับ “${name}” อยู่แล้ว`);
    }
  }
}

/** ให้บาร์โค้ดที่ใช้อยู่ของสินค้าตรงกับที่กำหนด เลขที่เอาออกใช้กับสินค้าอื่นได้ */
async function saveBarcodes({ tx, shopId }: CatalogEdit, productId: string, barcodes: string[]) {
  await tx.query(
    `UPDATE pos.product_barcodes SET archived_at = now()
     WHERE product_id = $1 AND archived_at IS NULL AND barcode <> ALL($2)`,
    [productId, barcodes],
  );
  await tx.query(
    `INSERT INTO pos.product_barcodes (shop_id, id, product_id, barcode)
     SELECT $1, uuidv7(), $2, code FROM unnest($3::text[]) WITH ORDINALITY AS wanted (code, position)
     WHERE NOT EXISTS (SELECT 1 FROM pos.product_barcodes
                       WHERE product_id = $2 AND barcode = code AND archived_at IS NULL)
     ORDER BY position`,
    [shopId, productId, barcodes],
  );
}

/** ให้กลุ่มตัวเลือกของสินค้าตรงกับที่กำหนดทั้งรายชื่อและลำดับ */
async function saveModifierGroups({ tx, shopId }: CatalogEdit, productId: string, ids: string[]) {
  await tx.query(
    `UPDATE pos.product_modifier_groups SET archived_at = now()
     WHERE product_id = $1 AND archived_at IS NULL AND group_id <> ALL($2)`,
    [productId, ids],
  );
  await tx.query(
    `INSERT INTO pos.product_modifier_groups AS link (shop_id, product_id, group_id, sort_order)
     SELECT $1, $2, id, position FROM unnest($3::uuid[]) WITH ORDINALITY AS wanted (id, position)
     ON CONFLICT (shop_id, product_id, group_id)
     DO UPDATE SET sort_order = excluded.sort_order, archived_at = NULL
     WHERE link.archived_at IS NOT NULL OR link.sort_order <> excluded.sort_order`,
    [shopId, productId, ids],
  );
}

/** ราคาตัวเลือกคิดต่อหน่วย ถ้าใช้กับสินค้าชั่งน้ำหนัก ราคาจะถูกคูณด้วยน้ำหนัก */
function requirePieceForModifiers({ sellBy, modifierGroupIds }: ProductValues): void {
  if (sellBy === 'weight' && modifierGroupIds.length > 0) {
    throw new AppError(
      409,
      'modifiers_need_piece',
      'สินค้าที่ขายตามน้ำหนักใช้ตัวเลือกไม่ได้ เอากลุ่มตัวเลือกออกก่อน',
    );
  }
}

/** ใช้เวลาจริงหลังได้ล็อก เพราะ `now()` คือเวลาเริ่ม transaction ซึ่งอาจเก่ากว่าต้นทุนที่เพิ่งบันทึก */
const saveCost = ({ tx, shopId }: CatalogEdit, productId: string, costSatang: number) =>
  tx.query(
    `INSERT INTO pos.product_costs (shop_id, product_id, effective_from, cost_satang)
     VALUES ($1, $2, clock_timestamp(), $3)`,
    [shopId, productId, costSatang],
  );

const COLUMNS = {
  name: 'name',
  categoryId: 'category_id',
  sku: 'sku',
  priceSatang: 'price_satang',
  costSatang: 'cost_satang',
  sellBy: 'sell_by',
  unitName: 'unit_name',
  taxCategory: 'tax_category',
  trackStock: 'track_stock',
  lowStockMilli: 'low_stock_milli',
  isAvailable: 'is_available',
  barcodes: 'barcodes',
  modifierGroupIds: 'modifier_group_ids',
} as const satisfies Record<keyof ProductValues, string>;
const FIELDS = Object.keys(COLUMNS) as (keyof ProductValues)[];

const forAudit = (values: Partial<ProductValues>, fields: readonly (keyof ProductValues)[]) =>
  Object.fromEntries(fields.map((field) => [COLUMNS[field], values[field] ?? null]));

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function registerProducts(app: FastifyInstance, database: Database): void {
  app.get('/v1/catalog', { config: { access: 'owner' } }, (request) =>
    database.withShop(
      ownerOf(request).shopId,
      async (tx): Promise<Catalog> => ({
        vatRegistered: await isVatRegistered(tx),
        categories: await readCategories(tx),
        products: await readProducts(tx, null),
        modifierGroups: await readModifierGroups(tx),
      }),
    ),
  );

  app.get('/v1/products/:id', { config: { access: 'owner' } }, (request) => {
    const { id } = parse(idParams, request.params);
    return database.withShop(ownerOf(request).shopId, (tx) => readProduct(tx, id));
  });

  app.post('/v1/products', { config: { access: 'owner' } }, async (request, reply) => {
    const { id, ...values } = parse(createProductSchema, request.body);
    const product = await editCatalog(database, request, async (edit) => {
      const { tx, shopId, record } = edit;
      const sent = await tx.query('SELECT 1 FROM pos.products WHERE id = $1', [id]);
      if (sent.rowCount) return readProduct(tx, id);

      const { rows } = await tx.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM pos.products WHERE archived_at IS NULL',
      );
      if ((rows[0]?.total ?? 0) >= MAX_PRODUCTS) {
        const limit = MAX_PRODUCTS.toLocaleString('en-US');
        throw new AppError(409, 'catalog_full', `มีสินค้าที่ขายอยู่ได้ไม่เกิน ${limit} ตัว`);
      }
      requirePieceForModifiers(values);
      await checkReferences(tx, id, values);
      await tx.query(
        `INSERT INTO pos.products (shop_id, id, name, category_id, sku, price_satang, sell_by,
           unit_name, tax_category, track_stock, is_available, low_stock_milli)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          shopId,
          id,
          values.name,
          values.categoryId,
          values.sku,
          values.priceSatang,
          values.sellBy,
          values.unitName,
          values.taxCategory,
          values.trackStock,
          values.isAvailable,
          values.lowStockMilli,
        ],
      );
      await saveBarcodes(edit, id, values.barcodes);
      await saveModifierGroups(edit, id, values.modifierGroupIds);
      if (values.costSatang !== null) await saveCost(edit, id, values.costSatang);
      await record({ action: 'create', entity: 'product', id, after: forAudit(values, FIELDS) });
      return readProduct(tx, id);
    });
    return reply.status(201).send(product);
  });

  app.patch('/v1/products/:id', { config: { access: 'owner' } }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { rev, ...change } = parse(updateProductSchema, request.body);
    return editCatalog(database, request, async (edit) => {
      const { tx, record } = edit;
      const before = await readProduct(tx, id);
      if (before.rev !== rev) {
        throw new AppError(409, 'product_changed', 'มีคนแก้สินค้านี้ก่อนคุณบันทึก');
      }

      if ('archived' in change) {
        await tx.query(
          'UPDATE pos.products SET archived_at = now(), updated_at = now() WHERE id = $1',
          [id],
        );
        await saveBarcodes(edit, id, []);
        await record({
          action: 'archive',
          entity: 'product',
          id,
          before: { name: before.name, barcodes: before.barcodes },
        });
        return before;
      }

      const changed = FIELDS.filter(
        (field) => change[field] !== undefined && !isSame(change[field], before[field]),
      );
      if (changed.length === 0) return before;
      const after = { ...before, ...change } as ProductValues;
      requirePieceForModifiers(after);
      if (changed.includes('sellBy')) {
        // กันรายการสต๊อกใหม่ระหว่างตรวจ ล็อกเฉพาะกรณีนี้เพราะทำให้งานที่อ้างถึงสินค้าต้องรอ
        await tx.query('SELECT 1 FROM pos.products WHERE id = $1 FOR UPDATE', [id]);
        const moved = await tx.query(
          'SELECT 1 FROM pos.stock_movements WHERE product_id = $1 LIMIT 1',
          [id],
        );
        if (moved.rowCount) {
          throw new AppError(
            409,
            'sell_by_locked',
            'สินค้านี้มีรายการสต๊อกแล้ว จึงเปลี่ยนวิธีขายไม่ได้ ให้เพิ่มเป็นสินค้าใหม่',
          );
        }
      }
      await checkReferences(
        tx,
        id,
        Object.fromEntries(changed.map((field) => [field, change[field]])),
      );

      // เขียนแถวสินค้าเสมอ แม้เปลี่ยนแค่บาร์โค้ด ต้นทุน หรือตัวเลือก `rev` จึงบอกได้ว่ามีการแก้
      await tx.query(
        `UPDATE pos.products SET name = $2, category_id = $3, sku = $4, price_satang = $5,
           sell_by = $6, unit_name = $7, tax_category = $8, track_stock = $9, is_available = $10,
           low_stock_milli = $11, updated_at = now() WHERE id = $1`,
        [
          id,
          after.name,
          after.categoryId,
          after.sku,
          after.priceSatang,
          after.sellBy,
          after.unitName,
          after.taxCategory,
          after.trackStock,
          after.isAvailable,
          after.lowStockMilli,
        ],
      );
      if (changed.includes('barcodes')) await saveBarcodes(edit, id, after.barcodes);
      if (changed.includes('modifierGroupIds')) {
        await saveModifierGroups(edit, id, after.modifierGroupIds);
      }
      if (changed.includes('costSatang') && after.costSatang !== null) {
        await saveCost(edit, id, after.costSatang);
      }
      await record({
        action: 'update',
        entity: 'product',
        id,
        // ชื่ออยู่ด้วยเสมอ ประวัติจึงบอกได้ว่าเป็นสินค้าตัวไหน
        before: { name: before.name, ...forAudit(before, changed) },
        after: forAudit(after, changed),
      });
      return readProduct(tx, id);
    });
  });
}
