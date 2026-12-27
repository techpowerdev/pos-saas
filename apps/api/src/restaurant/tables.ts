import {
  createTablesSchema,
  type DiningTable,
  MAX_TABLES,
  type NewDiningTable,
  tableNameKey,
  tableOrderSchema,
  updateTableSchema,
} from '@pos/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit, ownerOf, parse } from '../account/index.ts';
import { AppError, type Database, type ShopTransaction } from '../platform/index.ts';

type TableRow = DiningTable & { branchId: string; sortOrder: number };
type Change = { action: string; id: string; before?: object; after?: object };
type TableEdit = {
  tx: ShopTransaction;
  shopId: string;
  record: (change: Change) => Promise<void>;
};

const idParams = z.object({ id: z.guid() });

const tableNotFound = () => new AppError(404, 'table_not_found', 'โต๊ะนี้เลิกใช้แล้ว กรุณาเลือกโต๊ะใหม่');
const tableChanged = () =>
  new AppError(409, 'table_changed', 'มีคนแก้โต๊ะก่อนคุณ กรุณาตรวจค่าล่าสุดแล้วลองใหม่');

const alreadyAdded = () =>
  new AppError(
    409,
    'tables_already_added',
    'เพิ่มโต๊ะชุดนี้ไปก่อนแล้ว แต่ตอนนี้ไม่ตรงกับที่กรอก กรุณาตรวจรายการโต๊ะ แล้วแก้หรือเพิ่มใหม่',
  );

/** ทำทีละคำสั่งต่อร้าน เพดาน ชื่อซ้ำ และลำดับจึงตรวจก่อนเขียนได้ */
function editTables<T>(
  database: Database,
  request: FastifyRequest,
  work: (edit: TableEdit) => Promise<T>,
): Promise<T> {
  const { shopId, staffId } = ownerOf(request);
  return database.withShop(shopId, async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('tables:' || $1, 0))", [shopId]);
    return work({
      tx,
      shopId,
      record: ({ action, id, ...values }) =>
        audit(tx, {
          shopId,
          staffId,
          deviceId: request.identity.device?.deviceId,
          action: `table.${action}`,
          entity: 'table',
          entityId: id,
          ...values,
        }),
    });
  });
}

/** โต๊ะที่ยังใช้อยู่ตามลำดับที่แสดง */
async function readRows(tx: ShopTransaction): Promise<TableRow[]> {
  const { rows } = await tx.query<TableRow>(
    `SELECT id, rev::float8 AS rev, zone, name, branch_id AS "branchId", sort_order AS "sortOrder"
     FROM pos.dining_tables WHERE archived_at IS NULL ORDER BY sort_order, id`,
  );
  return rows;
}

const visible = ({ id, rev, zone, name }: TableRow): DiningTable => ({ id, rev, zone, name });
const readTables = async (tx: ShopTransaction) => ({ tables: (await readRows(tx)).map(visible) });

/** ชื่อโต๊ะอยู่บนบิล สองโต๊ะที่ชื่อเหมือนกันจึงแยกไม่ออก แม้อยู่คนละโซน */
function requireFreeNames(current: readonly TableRow[], names: readonly string[]): void {
  const taken = new Map(current.map(({ name }) => [tableNameKey(name), name]));
  const repeated = names.map((name) => taken.get(tableNameKey(name))).find(Boolean);
  if (repeated !== undefined) {
    throw new AppError(409, 'table_name_taken', `มี “${repeated}” อยู่แล้ว กรุณาใช้ชื่ออื่น`);
  }
}

async function addTables({ tx, shopId, record }: TableEdit, sent: readonly NewDiningTable[]) {
  const { rows } = await tx.query<NewDiningTable & { archived: boolean }>(
    `SELECT id, name, zone, archived_at IS NOT NULL AS archived
     FROM pos.dining_tables WHERE id = ANY($1)`,
    [sent.map(({ id }) => id)],
  );
  const known = new Map(rows.map((row) => [row.id, row]));
  const savedOf = ({ id }: NewDiningTable) => known.get(id.toLowerCase());
  // คำตอบครั้งก่อนหาย แล้วค่าที่กรอกหรือโต๊ะเปลี่ยนไปก่อนส่งซ้ำ ถ้าตอบว่าสำเร็จ เจ้าของจะเข้าใจผิด
  const isChanged = sent.some((table) => {
    const saved = savedOf(table);
    return saved && (saved.archived || saved.name !== table.name || saved.zone !== table.zone);
  });
  if (isChanged) throw alreadyAdded();
  const added = sent.filter((table) => !savedOf(table));
  const [first] = added;
  if (!first) return;

  const current = await readRows(tx);
  if (current.length + added.length > MAX_TABLES) {
    throw new AppError(409, 'too_many_tables', `มีโต๊ะได้ไม่เกิน ${MAX_TABLES} โต๊ะ`);
  }
  requireFreeNames(
    current,
    added.map(({ name }) => name),
  );
  // ร้านมีสาขาเดียวจนกว่าจะรองรับหลายสาขา
  await tx.query(
    `INSERT INTO pos.dining_tables (shop_id, id, branch_id, name, zone, sort_order)
     SELECT $1, id, (SELECT id FROM pos.branches WHERE archived_at IS NULL ORDER BY id LIMIT 1),
            name, zone, $5 + position
     FROM unnest($2::uuid[], $3::text[], $4::text[]) WITH ORDINALITY
       AS added (id, name, zone, position)`,
    [
      shopId,
      added.map(({ id }) => id),
      added.map(({ name }) => name),
      added.map(({ zone }) => zone),
      current.at(-1)?.sortOrder ?? -1,
    ],
  );
  await record({
    action: 'create',
    id: first.id,
    after: { tables: added.map(({ id, name, zone }) => ({ id, name, zone })) },
  });
}

/** ต้องเรียกหลัง registerAccount เพราะใช้ตัวตรวจสิทธิ์ของกลุ่มนั้น */
export function registerTables(app: FastifyInstance, database: Database): void {
  app.get('/v1/tables', { config: { access: 'owner' } }, (request) =>
    database.withShop(ownerOf(request).shopId, readTables),
  );

  app.post('/v1/tables', { config: { access: 'owner' } }, async (request, reply) => {
    const { tables } = parse(createTablesSchema, request.body);
    const saved = await editTables(database, request, async (edit) => {
      await addTables(edit, tables);
      return readTables(edit.tx);
    });
    return reply.status(201).send(saved);
  });

  app.patch('/v1/tables/:id', { config: { access: 'owner' } }, (request) => {
    const { id } = parse(idParams, request.params);
    const change = parse(updateTableSchema, request.body);
    return editTables(database, request, async ({ tx, record }): Promise<DiningTable> => {
      const current = await readRows(tx);
      const before = current.find((table) => table.id === id.toLowerCase());
      if (!before) throw tableNotFound();
      if (before.rev !== change.rev) throw tableChanged();
      const was = { name: before.name, zone: before.zone };

      if ('archived' in change) {
        await tx.query('UPDATE pos.dining_tables SET archived_at = now() WHERE id = $1', [id]);
        await record({ action: 'archive', id, before: was });
        return visible(before);
      }
      const { name, zone } = change;
      if (name === before.name && zone === before.zone) return visible(before);
      if (name !== before.name) {
        requireFreeNames(
          current.filter((table) => table !== before),
          [name],
        );
      }
      const { rows } = await tx.query<{ rev: number }>(
        `UPDATE pos.dining_tables SET name = $2, zone = $3 WHERE id = $1
         RETURNING rev::float8 AS rev`,
        [id, name, zone],
      );
      await record({ action: 'update', id, before: was, after: { name, zone } });
      return { id: before.id, rev: rows[0]?.rev ?? before.rev, name, zone };
    });
  });

  app.put('/v1/tables/order', { config: { access: 'owner' } }, (request) => {
    const { ids } = parse(tableOrderSchema, request.body);
    return editTables(database, request, async ({ tx, record }) => {
      const current = await readRows(tx);
      const wanted = ids.map((id) => id.toLowerCase());
      const known = new Set(current.map(({ id }) => id));
      const isSameSet =
        wanted.length === current.length &&
        new Set(wanted).size === wanted.length &&
        wanted.every((id) => known.has(id));
      if (!isSameSet) throw tableChanged();
      const firstMoved = wanted.find((id, index) => current[index]?.id !== id);
      if (firstMoved === undefined) return { tables: current.map(visible) };

      // เลขของแถวที่ไม่ขยับต้องไม่เปลี่ยน เครื่องขายจะได้ไม่ดึงซ้ำทุกโต๊ะ
      await tx.query(
        `UPDATE pos.dining_tables AS t SET sort_order = moved.position - 1
         FROM unnest($1::uuid[]) WITH ORDINALITY AS moved (id, position)
         WHERE t.id = moved.id AND t.sort_order <> moved.position - 1`,
        [wanted],
      );
      await record({ action: 'reorder', id: firstMoved });
      return readTables(tx);
    });
  });
}
