import { apiErrorSchema, fromJsonNames } from '@pos/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import type { AuthDatabase, BillingDatabase, Database } from './platform/index.ts';

const healthy = { ping: async () => {} } as unknown as Database;
const broken = {
  ping: async () => {
    throw new Error('connection refused');
  },
} as unknown as Database;

let app: ReturnType<typeof createApp>;
afterEach(() => app.close());

function start(database: Database, overrides: Partial<Parameters<typeof createApp>[0]> = {}) {
  const lines: string[] = [];
  app = createApp({
    database,
    auth: healthy as unknown as AuthDatabase,
    billing: healthy as unknown as BillingDatabase,
    operatorPhones: [],
    trialDays: 14,
    membershipOffer: null,
    authSecret: 'x'.repeat(32),
    appOrigin: 'http://localhost',
    otpDailyLimit: 1,
    logLevel: 'info',
    logStream: { write: (line) => lines.push(line) },
    ...overrides,
  });
  return lines;
}

describe('สถานะระบบ', () => {
  it('พร้อมใช้เมื่อฐานข้อมูลตอบ', async () => {
    start(healthy);
    expect((await app.inject('/healthz')).statusCode).toBe(200);
    expect((await app.inject('/readyz')).statusCode).toBe(200);
  });

  it('ฐานข้อมูลล่มแล้วโปรเซสยังอยู่ แต่ไม่พร้อมรับงาน', async () => {
    start(broken);
    expect((await app.inject('/healthz')).statusCode).toBe(200);
    const ready = await app.inject('/readyz');
    expect(ready.statusCode).toBe(503);
    expect(apiErrorSchema.parse(fromJsonNames(ready.json())).code).toBe('database_unavailable');
  });
});

describe('ข้อผิดพลาด', () => {
  it('เส้นทางที่ไม่มี ตอบรูปแบบกลาง', async () => {
    start(healthy);
    const response = await app.inject('/v1/nothing');
    expect(response.statusCode).toBe(404);
    expect(apiErrorSchema.parse(fromJsonNames(response.json())).code).toBe('not_found');
  });

  it('JSON ที่ผิดรูปแบบเป็นความผิดของผู้ส่ง ไม่ใช่ 500', async () => {
    start(healthy);
    app.post('/echo', async (request) => request.body);
    const response = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { 'content-type': 'application/json' },
      payload: '{',
    });
    expect(response.statusCode).toBe(400);
    expect(apiErrorSchema.parse(fromJsonNames(response.json())).code).toBe('bad_request');
  });

  it('ข้อผิดพลาดภายในไม่หลุดไปถึงผู้ใช้ และค้นใน log ได้ด้วย request_id', async () => {
    const lines = start(healthy);
    app.get('/boom', async () => {
      throw new Error('secret table name');
    });
    const response = await app.inject('/boom');
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain('secret table name');
    const { requestId } = apiErrorSchema.parse(fromJsonNames(response.json()));
    expect(lines.some((line) => line.includes(requestId) && line.includes('secret table'))).toBe(
      true,
    );
  });
});

describe('ชื่อช่องใน JSON', () => {
  it('โค้ดของเส้นทางเห็น camelCase ส่วนข้างนอกเห็น snake_case รวมข้อผิดพลาด', async () => {
    start(healthy);
    let seen: unknown;
    app.post('/echo', async (request) => {
      seen = request.body;
      return { shopId: 's1', items: [{ priceSatang: 5000 }] };
    });
    const payload = { register_id: 'r1', items: [{ unit_name: 'ชิ้น' }] };
    const response = await app.inject({ method: 'POST', url: '/echo', payload });
    expect(seen).toEqual({ registerId: 'r1', items: [{ unitName: 'ชิ้น' }] });
    expect(response.json()).toEqual({ shop_id: 's1', items: [{ price_satang: 5000 }] });

    const missing = await app.inject('/v1/nothing');
    expect(Object.keys(missing.json())).toEqual(['code', 'message', 'request_id']);
  });
});

describe('log', () => {
  it('ไม่มีข้อมูลลูกค้าจาก URL หรือรายละเอียดของฐานข้อมูล', async () => {
    const lines = start(healthy);
    app.get('/customers', async () => {
      throw Object.assign(new Error('duplicate key'), { detail: 'Key (phone)=(0800000001)' });
    });
    await app.inject('/customers?phone=0800000002');
    const log = lines.join('');
    expect(log).toContain('/customers');
    expect(log).toContain('duplicate key');
    expect(log).not.toContain('0800000001');
    expect(log).not.toContain('0800000002');
  });
});

describe('ปิดระบบ', () => {
  it('รอคำขอที่ค้างให้จบก่อน', async () => {
    start(healthy);
    let started = () => {};
    const inFlight = new Promise<void>((resolve) => {
      started = resolve;
    });
    app.get('/slow', async () => {
      started();
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { done: true };
    });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const response = fetch(`${address}/slow`);
    await inFlight;
    await app.close();
    expect(await (await response).json()).toEqual({ done: true });
  });
});

describe('ความปลอดภัยของคำขอ', () => {
  it('เส้นทางที่ลืมประกาศว่าใครใช้ได้ ทำให้ระบบไม่เริ่มทำงาน', () => {
    start(healthy);
    expect(() => app.get('/v1/forgotten', async () => ({}))).toThrow('/v1/forgotten');
  });

  it.each([undefined, 'https://evil.example', 'null'])('ไม่รับคำสั่งจากที่อื่น: %s', async (origin) => {
    start(healthy);
    for (const url of ['/v1/auth/logout', '/%761/auth/logout']) {
      const response = await app.inject({ method: 'POST', url, headers: origin ? { origin } : {} });
      expect(apiErrorSchema.parse(fromJsonNames(response.json())).code, url).toBe('wrong_origin');
    }
  });

  it('รับเฉพาะ JSON เพราะเว็บอื่นส่งแบบอื่นได้โดยเบราว์เซอร์ไม่ถามก่อน', async () => {
    start(healthy);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/auth/otp',
      headers: { origin: 'http://localhost', 'content-type': 'text/plain' },
      payload: '{"phone":"0800000001"}',
    });
    expect(response.statusCode).toBe(415);
  });

  it('หน้าเว็บใช้สคริปต์จากแอปเองเท่านั้น และคำตอบของ API ไม่ถูกเก็บ', async () => {
    start(healthy);
    const { headers } = await app.inject('/v1/me');
    expect(headers['content-security-policy']).toContain("default-src 'self'");
    expect(headers['cache-control']).toBe('no-store');
  });
});

describe('ตัวส่งต่อหน้า API', () => {
  const key = 'k'.repeat(32);
  const startBehindProxy = () => {
    start(healthy, { frontProxyKey: key, commit: 'abc123' });
    app.get('/ip', async (request) => ({ ip: request.clientIp }));
  };

  it.each([
    ['ไม่มีกุญแจ', { 'x-pos-client-ip': '203.0.113.1' }],
    ['กุญแจผิด', { 'x-pos-client-ip': '203.0.113.1', 'x-pos-proxy-key': 'x'.repeat(32) }],
    ['ไม่บอก IP', { 'x-pos-proxy-key': key }],
    ['IP ผิดรูปแบบ', { 'x-pos-client-ip': 'me', 'x-pos-proxy-key': key }],
  ])('ปฏิเสธทุกเส้นทางเมื่อ%s', async (_, headers) => {
    startBehindProxy();
    for (const url of ['/', '/ip', '/readyz', '/v1/me', '/nothing']) {
      const response = await app.inject({ url, headers });
      expect(response.statusCode, url).toBe(403);
      expect(response.json().code).toBe('wrong_address');
    }
  });

  it('โฮสต์ตรวจสถานะตรงได้ และรู้ว่ารุ่นไหนทำงานอยู่', async () => {
    startBehindProxy();
    expect((await app.inject('/healthz')).json()).toEqual({ status: 'ok', commit: 'abc123' });
  });

  it('เชื่อ IP ที่มากับกุญแจเท่านั้น', async () => {
    startBehindProxy();
    const headers = {
      'x-pos-client-ip': '203.0.113.1',
      'x-pos-proxy-key': key,
      'x-forwarded-for': '198.51.100.9',
    };
    expect((await app.inject({ url: '/ip', headers })).json()).toEqual({ ip: '203.0.113.1' });
    await app.close();

    start(healthy);
    app.get('/ip', async (request) => ({ ip: request.clientIp }));
    expect((await app.inject({ url: '/ip', headers })).json()).toEqual({ ip: '127.0.0.1' });
  });
});
