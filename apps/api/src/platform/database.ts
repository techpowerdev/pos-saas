import { Pool, type PoolClient } from 'pg';
import { z } from 'zod';

/** ใช้ได้เฉพาะภายใน work ของ withShop ที่สร้างมันขึ้นมา */
export type ShopTransaction = Pick<PoolClient, 'query'>;

export type Database = {
  /** สำเร็จเมื่อต่อฐานข้อมูลได้ด้วยบทบาทที่ปลอดภัย */
  ping(): Promise<void>;
  /** ทางเดียวที่เข้าถึงข้อมูลร้านได้ รหัสร้านต้องมาจากตัวตนที่ล็อกอิน ไม่ใช่จากคำขอ */
  withShop<T>(shopId: string, work: (tx: ShopTransaction) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

export function createDatabase(
  connectionString: string,
  onIdleError: (error: Error) => void,
): Database {
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: 2_000,
    query_timeout: 10_000,
    onConnect: requireIsolatedRole,
  });
  // ถ้าไม่รับ event นี้ การเชื่อมต่อที่ว่างอยู่หลุดครั้งเดียวจะทำให้ทั้งโปรเซสล่ม
  pool.on('error', onIdleError);
  return {
    ping: async () => {
      await pool.query('SELECT 1');
    },
    withShop: (shopId, work) => withShop(pool, shopId, work),
    close: () => pool.end(),
  };
}

/** กฎการแยกร้านเขียนให้ pos_app เท่านั้น จึงรับเฉพาะบทบาทนี้ และต้องไม่ได้สิทธิ์เพิ่มจากบทบาทอื่น */
async function requireIsolatedRole(client: Pick<PoolClient, 'query'>): Promise<void> {
  const { rows } = await client.query<{ safe: boolean }>(`
    SELECT rolname = 'pos_app' AND NOT rolsuper AND NOT rolbypassrls
      AND NOT EXISTS (SELECT 1 FROM pg_roles r
                      WHERE r.rolname <> current_user AND pg_has_role(current_user, r.oid, 'MEMBER'))
      AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                      WHERE n.nspname = 'pos' AND c.relowner = me.oid) AS safe
    FROM pg_roles me WHERE rolname = current_user`);
  if (rows[0]?.safe !== true) {
    throw new Error('DATABASE_URL ต้องใช้บทบาท pos_app ที่ไม่เป็นสมาชิกของบทบาทอื่น');
  }
}

/** withShop เป็นคนเปิดและปิด transaction เอง ส่วน SAVEPOINT และ ROLLBACK TO ใช้ได้ */
const transactionControl = /^\s*(begin|start|commit|end|abort|rollback(?!\s+to))\b/i;

export async function withShop<T>(
  pool: Pick<Pool, 'connect'>,
  shopId: string,
  work: (tx: ShopTransaction) => Promise<T>,
): Promise<T> {
  if (!z.guid().safeParse(shopId).success) throw new Error('รหัสร้านไม่ใช่ UUID');
  const client = await pool.connect();
  let open = true;
  const query = (...args: [string | { text: string }, ...unknown[]]) => {
    // โค้ดที่ลืม await อาจเรียกหลังจบงาน ซึ่งตอนนั้นการเชื่อมต่อนี้อาจเป็นของร้านอื่นแล้ว
    if (!open) return Promise.reject(new Error('transaction นี้จบไปแล้ว'));
    const text = typeof args[0] === 'string' ? args[0] : args[0].text;
    if (transactionControl.test(text)) {
      return Promise.reject(new Error('ห้ามคุม transaction เองใน withShop'));
    }
    return Reflect.apply(client.query, client, args);
  };

  try {
    // ระบุระดับเอง เพราะการตรวจยอดคืนเงินต้องเห็นใบคืนที่เพิ่งบันทึกจากเครื่องอื่น
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    // true = ค่าหายเมื่อจบ transaction จึงไม่ค้างไปถึงคำขอถัดไป
    await client.query("SELECT set_config('app.shop_id', $1, true)", [shopId]);
    const result = await work({ query: query as unknown as ShopTransaction['query'] });
    open = false;
    // ถ้า work กลืนข้อผิดพลาดของคำสั่งไว้ PostgreSQL จะตอบ ROLLBACK แทน COMMIT โดยไม่แจ้งว่าผิดพลาด
    const { command } = await client.query('COMMIT');
    if (command !== 'COMMIT') throw new Error('transaction ถูกยกเลิก เพราะมีคำสั่งที่ผิดพลาด');
    client.release();
    return result;
  } catch (error) {
    open = false;
    const rollbackError = await client.query('ROLLBACK').then(
      () => undefined,
      (reason: Error) => reason,
    );
    // ยกเลิกไม่สำเร็จแปลว่าไม่รู้สถานะของการเชื่อมต่อ จึงทิ้งแทนการคืนให้คำขออื่น
    client.release(rollbackError);
    throw error;
  }
}
