import { Pool } from 'pg';

export type Database = Pick<Pool, 'query'>;

export function createPool(connectionString: string, onIdleError: (error: Error) => void): Pool {
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: 2_000,
    query_timeout: 10_000,
  });
  // ถ้าไม่รับ event นี้ การเชื่อมต่อที่ว่างอยู่หลุดครั้งเดียวจะทำให้ทั้งโปรเซสล่ม
  pool.on('error', onIdleError);
  return pool;
}
