import { Pool, type PoolClient } from 'pg';
import { z } from 'zod';
import { createShopShare } from './shop-share.ts';

export { DatabaseError } from 'pg';

/** ใช้ได้เฉพาะภายใน work ของ withShop ที่สร้างมันขึ้นมา */
export type ShopTransaction = Pick<PoolClient, 'query'>;

type WorkOptions = {
  /** งานที่อ่านหรือเขียนข้อมูลมาก เช่น รายงาน ต้องประกาศ เพื่อเหลือที่ให้การส่งบิล */
  heavy: boolean;
};

export type Database = {
  /** สำเร็จเมื่อต่อฐานข้อมูลได้ด้วยบทบาทที่ปลอดภัย */
  ping(): Promise<void>;
  /** ทางเดียวที่เข้าถึงข้อมูลร้านได้ รหัสร้านต้องมาจากตัวตนที่ล็อกอิน ไม่ใช่จากคำขอ */
  withShop<T>(
    shopId: string,
    work: (tx: ShopTransaction) => Promise<T>,
    options?: WorkOptions,
  ): Promise<T>;
  /**
   * อ่านอย่างเดียว ทุกคำสั่งเห็นข้อมูล ณ เวลาเดียวกัน ใช้เมื่อยอดจากหลายคำสั่งต้องตรงกัน
   * นับเป็นงานหนักเสมอ
   */
  withShopSnapshot<T>(shopId: string, work: (tx: ShopTransaction) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

export type AuthDatabase = {
  ping(): Promise<void>;
  /** ข้อมูลที่ต้องอ่านก่อนรู้ว่าเป็นร้านไหน ใช้ได้เฉพาะกลุ่ม account */
  withAuth<T>(work: (tx: ShopTransaction) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

export type BillingDatabase = {
  ping(): Promise<void>;
  /** ค่าสมาชิกของทุกร้าน ใช้ได้เฉพาะกลุ่ม account */
  withBilling<T>(work: (tx: ShopTransaction) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

export function createDatabase(
  connectionString: string,
  onIdleError: (error: Error) => void,
): Database {
  const pool = createPool(connectionString, 'pos_app', onIdleError);
  // คืนส่วนแบ่งหลังคืนการเชื่อมต่อแล้ว งานถัดไปจึงมีการเชื่อมต่อให้ใช้
  const share = createShopShare(SHARE_LIMITS);
  return {
    ping: () => ping(pool),
    withShop: (shopId, work, { heavy } = { heavy: false }) =>
      share({ shopId, heavy }, () => withShop(pool, shopId, work)),
    withShopSnapshot: (shopId, work) =>
      share({ shopId, heavy: true }, () => withShop(pool, shopId, work, SNAPSHOT)),
    close: () => pool.end(),
  };
}

export function createAuthDatabase(
  connectionString: string,
  onIdleError: (error: Error) => void,
): AuthDatabase {
  const pool = createPool(connectionString, 'pos_auth', onIdleError);
  return {
    ping: () => ping(pool),
    withAuth: (work) => inTransaction(pool, async () => {}, work),
    close: () => pool.end(),
  };
}

export function createBillingDatabase(
  connectionString: string,
  onIdleError: (error: Error) => void,
): BillingDatabase {
  const pool = createPool(connectionString, 'pos_billing', onIdleError);
  return {
    ping: () => ping(pool),
    withBilling: (work) => inTransaction(pool, async () => {}, work),
    close: () => pool.end(),
  };
}

const ROLES = {
  pos_app: { schema: 'pos', variable: 'DATABASE_URL' },
  pos_auth: { schema: 'auth', variable: 'AUTH_DATABASE_URL' },
  pos_billing: { schema: 'pos', variable: 'BILLING_DATABASE_URL' },
};

/** ฐานข้อมูลยกเลิกคำสั่งที่นานกว่านี้เอง คำสั่งที่ช้าของร้านหนึ่งจึงไม่กินแรงที่ทุกร้านใช้ร่วมกัน */
const STATEMENT_TIMEOUT_MS = 10_000;
/** นานกว่าค่าข้างบน ฐานข้อมูลจึงได้ตอบก่อน เหลือไว้กันกรณีที่ฐานข้อมูลไม่ตอบเลย */
const NO_REPLY_TIMEOUT_MS = 12_000;

const MAX_CONNECTIONS = 10;
/** ส่วนแบ่งของ MAX_CONNECTIONS แก้ค่าใดค่าหนึ่งต้องทบทวนทั้งหมด (spec T8) */
const SHARE_LIMITS = { perShop: 4, heavyPerShop: 2, heavyTotal: 4, maxWaitMs: 5000 };

function createPool(
  connectionString: string,
  role: keyof typeof ROLES,
  onIdleError: (error: Error) => void,
): Pool {
  const pool = new Pool({
    connectionString,
    max: MAX_CONNECTIONS,
    connectionTimeoutMillis: 2_000,
    query_timeout: NO_REPLY_TIMEOUT_MS,
    onConnect: (client) => requireRole(client, role),
  });
  // ถ้าไม่รับ event นี้ การเชื่อมต่อที่ว่างอยู่หลุดครั้งเดียวจะทำให้ทั้งโปรเซสล่ม
  pool.on('error', onIdleError);
  return pool;
}

async function ping(pool: Pool): Promise<void> {
  await pool.query('SELECT 1');
}

/** กฎการแยกร้านและสิทธิ์เขียนให้แต่ละบทบาทโดยเฉพาะ จึงต้องตรงบทบาท และไม่ได้สิทธิ์เพิ่มจากบทบาทอื่น */
async function requireRole(
  client: Pick<PoolClient, 'query'>,
  role: keyof typeof ROLES,
): Promise<void> {
  const { schema, variable } = ROLES[role];
  const { rows } = await client.query<{ safe: boolean }>(
    `SELECT rolname = $1 AND NOT rolsuper AND NOT rolbypassrls
      AND NOT EXISTS (SELECT 1 FROM pg_roles r
                      WHERE r.rolname <> current_user AND pg_has_role(current_user, r.oid, 'MEMBER'))
      AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                      WHERE n.nspname = $2 AND c.relowner = me.oid) AS safe
    FROM pg_roles me WHERE rolname = current_user`,
    [role, schema],
  );
  if (rows[0]?.safe !== true) {
    throw new Error(`${variable} ต้องใช้บทบาท ${role} ที่ไม่เป็นสมาชิกของบทบาทอื่น`);
  }
}

/** ตัวเรียกเป็นคนเปิดและปิด transaction เอง ส่วน SAVEPOINT และ ROLLBACK TO ใช้ได้ */
const TRANSACTION_CONTROL = /^\s*(begin|start|commit|end|abort|rollback(?!\s+to))\b/i;

/** ระบุระดับเอง เพราะการตรวจยอดคืนเงินต้องเห็นใบคืนที่เพิ่งบันทึกจากเครื่องอื่น */
const LATEST = 'READ COMMITTED';
const SNAPSHOT = 'REPEATABLE READ READ ONLY';

export async function withShop<T>(
  pool: Pick<Pool, 'connect'>,
  shopId: string,
  work: (tx: ShopTransaction) => Promise<T>,
  mode = LATEST,
): Promise<T> {
  if (!z.guid().safeParse(shopId).success) throw new Error('รหัสร้านไม่ใช่ UUID');
  // true = ค่าหายเมื่อจบ transaction จึงไม่ค้างไปถึงคำขอถัดไป
  const setShop = (client: PoolClient) =>
    client.query("SELECT set_config('app.shop_id', $1, true)", [shopId]);
  return inTransaction(pool, setShop, work, mode);
}

async function inTransaction<T>(
  pool: Pick<Pool, 'connect'>,
  prepare: (client: PoolClient) => Promise<unknown>,
  work: (tx: ShopTransaction) => Promise<T>,
  mode = LATEST,
): Promise<T> {
  const client = await pool.connect();
  // pool รับ event นี้ให้เฉพาะการเชื่อมต่อที่ว่าง ถ้าตัวที่ใช้อยู่หลุดโดยไม่มีตัวรับ ทั้งโปรเซสจะล่ม
  // ไม่ต้องทำอะไรต่อ เพราะคำสั่งที่ค้างและคำสั่งถัดไปจะ reject เอง
  const ignoreError = () => {};
  client.on('error', ignoreError);
  const release = (error?: Error) => {
    client.off('error', ignoreError);
    client.release(error);
  };
  let open = true;
  const query = (...args: [string | { text: string }, ...unknown[]]) => {
    // โค้ดที่ลืม await อาจเรียกหลังจบงาน ซึ่งตอนนั้นการเชื่อมต่อนี้อาจเป็นของร้านอื่นแล้ว
    if (!open) return Promise.reject(new Error('transaction นี้จบไปแล้ว'));
    const text = typeof args[0] === 'string' ? args[0] : args[0].text;
    if (TRANSACTION_CONTROL.test(text)) {
      return Promise.reject(new Error('ห้ามคุม transaction เอง'));
    }
    return Reflect.apply(client.query, client, args);
  };

  try {
    // ตั้งทุก transaction แทนตอนเปิดการเชื่อมต่อ เพราะตัวรวมการเชื่อมต่อบางตัวไม่รับค่านี้ตอนเปิด
    await client.query(
      `BEGIN ISOLATION LEVEL ${mode}; SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`,
    );
    await prepare(client);
    const result = await work({ query: query as unknown as ShopTransaction['query'] });
    open = false;
    // ถ้า work กลืนข้อผิดพลาดของคำสั่งไว้ PostgreSQL จะตอบ ROLLBACK แทน COMMIT โดยไม่แจ้งว่าผิดพลาด
    const { command } = await client.query('COMMIT');
    if (command !== 'COMMIT') throw new Error('transaction ถูกยกเลิก เพราะมีคำสั่งที่ผิดพลาด');
    release();
    return result;
  } catch (error) {
    open = false;
    const rollbackError = await client.query('ROLLBACK').then(
      () => undefined,
      (reason: Error) => reason,
    );
    // ยกเลิกไม่สำเร็จแปลว่าไม่รู้สถานะของการเชื่อมต่อ จึงทิ้งแทนการคืนให้คำขออื่น
    release(rollbackError);
    throw error;
  }
}
