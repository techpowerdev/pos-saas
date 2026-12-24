import { expect, it } from 'vitest';
import { loadConfig, loadMigrationConfig } from './config.ts';

const DATABASE_URL = 'postgres://user:hunter2@db/pos';
const required = {
  DATABASE_URL,
  AUTH_DATABASE_URL: DATABASE_URL,
  AUTH_SECRET: 'x'.repeat(32),
  APP_ORIGIN: 'http://localhost:3000',
  SMS_PROVIDER: 'log',
  OTP_DAILY_LIMIT: '100',
};

it('ใช้ค่าเริ่มต้นเมื่อตั้งแค่ค่าที่จำเป็น', () => {
  expect(loadConfig(required)).toMatchObject({ PORT: 3000, LOG_LEVEL: 'info' });
});

it('บอกชื่อตัวแปรที่ขาด', () => {
  expect(() => loadConfig({})).toThrow('DATABASE_URL');
});

it('ไม่พิมพ์ค่าที่ผิด เพราะอาจมีรหัสผ่าน', () => {
  const load = () =>
    loadConfig({ ...required, DATABASE_URL: 'mysql://user:hunter2@db/pos', PORT: 'abc' });
  expect(load).toThrow('DATABASE_URL, PORT');
  expect(load).not.toThrow('hunter2');
});

it('migration ใช้ตัวแปรของตัวเอง ไม่ยืมของ API', () => {
  expect(() => loadMigrationConfig({ DATABASE_URL })).toThrow(
    'MIGRATION_DATABASE_URL, MIGRATIONS_DIR',
  );
});

it('ไม่ยอมใช้ตัวส่ง SMS จำลองบนโดเมนจริง เพราะรหัสจะอยู่ใน log', () => {
  expect(() => loadConfig({ ...required, APP_ORIGIN: 'https://pos.example' })).toThrow(
    'SMS_PROVIDER',
  );
});

it.each(['http://localhost:3000/', 'localhost', 'http://localhost/app'])(
  'APP_ORIGIN ต้องเทียบกับ Origin ของเบราว์เซอร์ได้ตรงตัว ไม่รับ %s',
  (APP_ORIGIN) => expect(() => loadConfig({ ...required, APP_ORIGIN })).toThrow('APP_ORIGIN'),
);
