import { apiErrorSchema } from '@pos/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import type { Database } from './platform/index.ts';

const healthy = { query: async () => ({ rows: [] }) } as unknown as Database;
const broken = {
  query: async () => {
    throw new Error('connection refused');
  },
} as unknown as Database;

let app: ReturnType<typeof createApp>;
afterEach(() => app.close());

function start(database: Database) {
  const lines: string[] = [];
  app = createApp({ database, logLevel: 'info', logStream: { write: (line) => lines.push(line) } });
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
    expect(apiErrorSchema.parse(ready.json()).code).toBe('database_unavailable');
  });
});

describe('ข้อผิดพลาด', () => {
  it('เส้นทางที่ไม่มี ตอบรูปแบบกลาง', async () => {
    start(healthy);
    const response = await app.inject('/v1/nothing');
    expect(response.statusCode).toBe(404);
    expect(apiErrorSchema.parse(response.json()).code).toBe('not_found');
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
    expect(apiErrorSchema.parse(response.json()).code).toBe('bad_request');
  });

  it('ข้อผิดพลาดภายในไม่หลุดไปถึงผู้ใช้ และค้นใน log ได้ด้วย request_id', async () => {
    const lines = start(healthy);
    app.get('/boom', async () => {
      throw new Error('secret table name');
    });
    const response = await app.inject('/boom');
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain('secret table name');
    const { request_id } = apiErrorSchema.parse(response.json());
    expect(lines.some((line) => line.includes(request_id) && line.includes('secret table'))).toBe(
      true,
    );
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
