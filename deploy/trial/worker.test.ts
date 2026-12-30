import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { contentSecurityPolicy } from '../../apps/api/src/platform/security.ts';
import worker from './worker.ts';

const env = {
  ASSETS: { fetch: async (request: Request) => new Response(new URL(request.url).pathname) },
  API_URL: 'https://api.example',
  FRONT_PROXY_KEY: 'key',
};
afterEach(() => vi.unstubAllGlobals());

function catchForwarded() {
  const seen: Request[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    seen.push(request);
    return new Response('{}', { status: 201 });
  });
  return seen;
}

it('หน้าแรกเป็นไฟล์ของแอป ไม่ต้องรอ API', async () => {
  const seen = catchForwarded();
  const response = await worker.fetch(new Request('https://app.example/?a=1'), env);
  expect(await response.text()).toBe('/index.html');
  expect(seen).toEqual([]);
});

it('ส่งต่อคำขอครบ และแทน IP กับกุญแจที่ผู้ใช้ปลอมมา', async () => {
  const seen = catchForwarded();
  const request = new Request('https://app.example/v1/things?limit=2', {
    method: 'POST',
    body: '{"a":1}',
    headers: {
      cookie: 'c=1',
      origin: 'https://app.example',
      'cf-connecting-ip': '203.0.113.1',
      'x-pos-client-ip': '198.51.100.9',
      'x-pos-proxy-key': 'guess',
    },
  });
  expect((await worker.fetch(request, env)).status).toBe(201);
  const [forwarded] = seen;
  expect(forwarded?.url).toBe('https://api.example/v1/things?limit=2');
  expect(forwarded?.method).toBe('POST');
  expect(await forwarded?.text()).toBe('{"a":1}');
  expect(Object.fromEntries(forwarded?.headers ?? [])).toMatchObject({
    cookie: 'c=1',
    origin: 'https://app.example',
    'x-pos-client-ip': '203.0.113.1',
    'x-pos-proxy-key': 'key',
  });
});

it.each(['/healthz', '/stock', '/assets/none.js', '/v1', '/%761/me', '//evil.example/v1/x'])(
  'ตอบ 404 เองโดยไม่ส่งต่อ %s',
  async (path) => {
    const seen = catchForwarded();
    const response = await worker.fetch(new Request(`https://app.example${path}`), env);
    expect(response.status).toBe(404);
    expect(seen).toEqual([]);
  },
);

it('ส่งต่อ /readyz เพื่อตรวจทั้งเส้นทางหลังปล่อยรุ่น', async () => {
  const seen = catchForwarded();
  await worker.fetch(new Request('https://app.example/readyz'), env);
  expect(seen[0]?.url).toBe('https://api.example/readyz');
});

it('หน้าเว็บมีกฎความปลอดภัยชุดเดียวกับที่ API ส่ง', () => {
  const headers = readFileSync(new URL('_headers', import.meta.url), 'utf8');
  expect(headers).toContain(`  content-security-policy: ${contentSecurityPolicy}\n`);
  expect(headers).toContain('  x-content-type-options: nosniff\n');
  expect(headers).toContain('  referrer-policy: no-referrer\n');
});
