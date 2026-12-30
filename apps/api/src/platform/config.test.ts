import { describe, expect, it } from 'vitest';
import { loadConfig, loadMigrationConfig } from './config.ts';

const DATABASE_URL = 'postgres://user:hunter2@db/pos';
const required = {
  DATABASE_URL,
  AUTH_DATABASE_URL: DATABASE_URL,
  AUTH_SECRET: 'x'.repeat(32),
  APP_ORIGIN: 'http://localhost:3000',
  SMS_PROVIDER: 'log',
  OTP_DAILY_LIMIT: '100',
  BILLING_DATABASE_URL: DATABASE_URL,
  TRIAL_DAYS: '14',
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

it('ระบบทดลองต้องมีรายชื่อเบอร์ ไม่งั้นใครก็ขอรหัสได้', () => {
  const trial = { ...required, APP_ORIGIN: 'https://pos.example', SMS_PROVIDER: 'trial' };
  expect(() => loadConfig(trial)).toThrow('TRIAL_PHONES');
  expect(loadConfig({ ...trial, TRIAL_PHONES: '080-000-0001' }).TRIAL_PHONES).toEqual([
    '+66800000001',
  ]);
});

it('ไม่รับกุญแจของตัวส่งต่อที่สั้นจนเดาได้', () => {
  expect(() => loadConfig({ ...required, FRONT_PROXY_KEY: 'short' })).toThrow('FRONT_PROXY_KEY');
});

it.each(['http://localhost:3000/', 'localhost', 'http://localhost/app'])(
  'APP_ORIGIN ต้องเทียบกับ Origin ของเบราว์เซอร์ได้ตรงตัว ไม่รับ %s',
  (APP_ORIGIN) => expect(() => loadConfig({ ...required, APP_ORIGIN })).toThrow('APP_ORIGIN'),
);

describe('ค่าสมาชิก', () => {
  const offer = {
    MEMBERSHIP_MONTH_SATANG: '10000',
    MEMBERSHIP_YEAR_SATANG: '100000',
    MEMBERSHIP_PROMPTPAY_ID: '0800000000',
    MEMBERSHIP_PAYEE_NAME: 'ผู้รับเงินสมมติ',
  };

  it('ตั้งครบหรือไม่ตั้งเลยได้ แต่ตั้งไม่ครบไม่ได้ เพราะร้านจะเห็นหน้าจ่ายที่จ่ายไม่ได้', () => {
    expect(loadConfig(required).MEMBERSHIP_MONTH_SATANG).toBeUndefined();
    expect(loadConfig({ ...required, ...offer }).MEMBERSHIP_MONTH_SATANG).toBe(10_000);
    const { MEMBERSHIP_PROMPTPAY_ID: _, ...partial } = offer;
    expect(() => loadConfig({ ...required, ...partial })).toThrow(/: MEMBERSHIP_PROMPTPAY_ID$/);
  });

  it('เบอร์ทีมงานพิมพ์แบบใดก็ได้ ไม่ตั้งคือไม่มีใคร และเบอร์ผิดทำให้ระบบไม่เริ่ม', () => {
    expect(loadConfig(required).OPERATOR_PHONES).toEqual([]);
    const phones = '080-000-0001, +66800000002,';
    expect(loadConfig({ ...required, OPERATOR_PHONES: phones }).OPERATOR_PHONES).toEqual([
      '+66800000001',
      '+66800000002',
    ]);
    expect(() => loadConfig({ ...required, OPERATOR_PHONES: '12345' })).toThrow('OPERATOR_PHONES');
  });
});
