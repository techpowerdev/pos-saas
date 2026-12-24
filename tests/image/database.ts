import { Client, type QueryResultRow } from 'pg';
import { DB_PORT } from './compose.ts';

export type Role = 'pos' | 'pos_owner' | 'pos_app' | 'pos_auth' | 'pos_billing';

/** `pos` คือผู้ดูแลเซิร์ฟเวอร์ใน compose.yaml ใช้เตรียมและตรวจข้อมูลเท่านั้น */
export const databaseUrl = (role: Role, database = 'pos') =>
  `postgres://${role}:pos-local-only@127.0.0.1:${DB_PORT}/${database}`;

export async function connect(role: Role, database = 'pos'): Promise<Client> {
  const client = new Client({ connectionString: databaseUrl(role, database) });
  // app.test.ts หยุดฐานข้อมูลระหว่างทดสอบ การเชื่อมต่อที่หลุดต้องไม่ทำให้ชุดทดสอบล่ม
  client.on('error', () => {});
  await client.connect();
  return client;
}

export async function queryAs<Row extends QueryResultRow>(
  role: Role,
  database: string,
  sql: string,
  values: unknown[] = [],
): Promise<Row[]> {
  const client = await connect(role, database);
  try {
    return (await client.query<Row>(sql, values)).rows;
  } finally {
    await client.end();
  }
}
