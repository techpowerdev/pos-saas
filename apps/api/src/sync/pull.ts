import { fromJsonNames, type PullResponse, pullResponseSchema } from '@pos/core';
import { AppError, type Database } from '../platform/index.ts';
import type { Sender } from './handler.ts';
import { countQuarantined } from './quarantine-list.ts';

const PAGE_ROWS = 1000;

/** ชื่อในคำตอบคู่กับตาราง ต้นทุนไม่อยู่ในนี้ และคอลัมน์ที่ไม่อยู่ใน `pullResponseSchema` ถูกตัดทิ้ง */
const TABLES = {
  shops: 'shops',
  tax_profiles: 'shop_tax_profiles',
  branches: 'branches',
  registers: 'registers',
  staff: 'staff',
  categories: 'categories',
  products: 'products',
  product_barcodes: 'product_barcodes',
  modifier_groups: 'modifier_groups',
  modifiers: 'modifiers',
  product_modifier_groups: 'product_modifier_groups',
  dining_tables: 'dining_tables',
};

const changedRows = (table: string) =>
  `pos.${table} WHERE ${table === 'shops' ? 'id' : 'shop_id'} = $1 AND rev > $2 AND rev <= $3`;

/** เลขของแถวสุดท้ายในหน้า ไม่มีแถวคือที่เหลือไม่ถึงหนึ่งหน้า */
const pageEndSql = `
  SELECT rev FROM (${Object.values(TABLES)
    .map((table) => `(SELECT rev FROM ${changedRows(table)} ORDER BY rev LIMIT ${PAGE_ROWS})`)
    .join(' UNION ALL ')}) AS changed
  ORDER BY rev OFFSET ${PAGE_ROWS - 1} LIMIT 1`;

/** อ่านทุกตารางในคำสั่งเดียว จึงเห็นข้อมูล ณ เวลาเดียวกัน */
const pageSql = `SELECT ${Object.entries(TABLES)
  .map(
    ([name, table]) =>
      `(SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]') FROM (SELECT * FROM ${changedRows(table)}) t) AS ${name}`,
  )
  .join(', ')}`;

const CONTEXT_SQL = `SELECT
  (SELECT coalesce(jsonb_agg(to_jsonb(v)), '[]') FROM ref.vat_rates v) AS vat_rates,
  (SELECT coalesce(jsonb_agg(to_jsonb(d)), '[]') FROM pos.doc_series d
   WHERE d.shop_id = $1 AND d.device_id = $2) AS doc_series,
  (SELECT to_jsonb(e) FROM pos.entitlements e WHERE e.shop_id = $1) AS entitlement`;

/** ข้อมูลร้านที่เปลี่ยนหลังเลข `from` ครั้งละไม่เกินหนึ่งหน้า */
export async function pull(
  database: Database,
  { shopId, deviceId }: Sender,
  from: number,
): Promise<PullResponse> {
  return database.withShop(shopId, async (tx) => {
    // อ่านเลขล่าสุดก่อน แถวที่แก้ระหว่างอ่านได้เลขใหม่กว่านี้ จึงไปอยู่ในการดึงครั้งถัดไป
    const { rows: revs } = await tx.query<{
      last_rev: string;
      now: Date;
      restore_id: string | null;
    }>(
      `SELECT last_rev, now(),
         (SELECT id FROM ref.restores ORDER BY recorded_at DESC, id DESC LIMIT 1) AS restore_id
       FROM pos.shop_revs WHERE shop_id = $1`,
      [shopId],
    );
    const last = Number(revs[0]?.last_rev);
    if (from > last) {
      throw new AppError(409, 'cursor_ahead', 'ข้อมูลในเครื่องใหม่กว่าเซิร์ฟเวอร์ กรุณาติดต่อผู้ดูแลระบบ');
    }
    // ร้านที่เพิ่งสร้างมีแถวที่เลขเป็น 0 การดึงครั้งแรกต้องได้แถวนั้นด้วย
    const after = from === 0 ? -1 : from;
    const { rows: ends } = await tx.query<{ rev: string }>(pageEndSql, [shopId, after, last]);
    const to = Number(ends[0]?.rev ?? last);
    const { rows: pages } = await tx.query<object>(pageSql, [shopId, after, to]);
    const { rows: contexts } = await tx.query<object>(CONTEXT_SQL, [shopId, deviceId]);
    return pullResponseSchema.parse({
      ...(fromJsonNames({ ...pages[0] }) as object),
      context: fromJsonNames({ ...contexts[0] }),
      shopId,
      deviceId,
      serverTime: revs[0]?.now.toISOString(),
      from,
      to,
      hasMore: to < last,
      restoreId: revs[0]?.restore_id ?? null,
      quarantined: await countQuarantined(tx, { shopId, deviceId }),
    });
  });
}
