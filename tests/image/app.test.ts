import { expect, it } from 'vitest';
import { baseUrl, compose } from './compose.ts';

const status = async (path: string) => (await fetch(baseUrl + path)).status;

it('ต่อ PostgreSQL ได้', async () => {
  expect(await status('/healthz')).toBe(200);
  expect(await status('/readyz')).toBe(200);
  expect(
    await compose('exec', '-T', 'db', 'psql', '-U', 'pos', '-Atc', 'SHOW server_version_num'),
  ).toMatch(/^18/);
});

it('ส่งหน้าเว็บพร้อมไฟล์สคริปต์จากที่อยู่เดียวกัน', async () => {
  const page = await fetch(baseUrl);
  expect(page.headers.get('content-type')).toContain('text/html');
  const script = /src="(\/assets\/[^"]+\.js)"/.exec(await page.text())?.[1];
  expect(await status(script ?? '/missing-script')).toBe(200);
});

it('ไม่รันด้วย root', async () => {
  expect(await compose('exec', '-T', 'app', 'id', '-un')).toBe('node');
});

it('ฐานข้อมูลล่มแล้ว API ไม่ล่ม และกลับมาเองเมื่อฐานข้อมูลฟื้น', async () => {
  await compose('stop', 'db');
  expect(await status('/readyz')).toBe(503);
  expect(await status('/healthz')).toBe(200);
  // บางครั้ง Docker ยังบอกว่าฐานข้อมูลรันอยู่หลังหยุดเสร็จ คำสั่งเปิดจะไม่ทำอะไร
  await expect.poll(() => compose('ps', '-a', '--format', '{{.State}}', 'db')).toBe('exited');
  await compose('up', '-d', '--no-build', '--wait', 'db');
  await expect.poll(() => status('/readyz'), { timeout: 20_000 }).toBe(200);
});

it('ปิดตัวเรียบร้อยเมื่อโฮสต์สั่งหยุด', async () => {
  const container = await compose('ps', '-q', 'app');
  await compose('stop', 'app');
  const state = JSON.parse(await compose('ps', '-a', '--format', 'json', 'app'));
  expect(container).not.toBe('');
  expect(state.ExitCode).toBe(0);
  await compose('up', '-d', '--no-build', '--wait', 'app');
});

it('ส่ง service worker ที่ไม่ค้างในแคช และไม่มีหน้าทดสอบติดไปด้วย', async () => {
  const worker = await fetch(`${baseUrl}/sw.js`);
  expect(worker.status).toBe(200);
  expect(worker.headers.get('content-type')).toContain('javascript');
  expect(worker.headers.get('cache-control')).toContain('max-age=0');
  expect(await status('/storage-test.html')).toBe(404);
  expect(await status('/storage-test/storage-test.html')).toBe(404);
});
