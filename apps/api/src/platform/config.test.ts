import { expect, it } from 'vitest';
import { loadConfig } from './config.ts';

const DATABASE_URL = 'postgres://user:hunter2@db/pos';

it('ใช้ค่าเริ่มต้นเมื่อตั้งแค่ฐานข้อมูล', () => {
  expect(loadConfig({ DATABASE_URL })).toMatchObject({ PORT: 3000, LOG_LEVEL: 'info' });
});

it('บอกชื่อตัวแปรที่ขาด', () => {
  expect(() => loadConfig({})).toThrow('DATABASE_URL');
});

it('ไม่พิมพ์ค่าที่ผิด เพราะอาจมีรหัสผ่าน', () => {
  const load = () => loadConfig({ DATABASE_URL: 'mysql://user:hunter2@db/pos', PORT: 'abc' });
  expect(load).toThrow('DATABASE_URL, PORT');
  expect(load).not.toThrow('hunter2');
});
