// ทำให้แอปเปิดได้ตอนไม่มีเน็ต (ADR A3-02) ไฟล์นี้ build แยกโดย service-worker-plugin.ts

/** รหัสรุ่น และ path พร้อม SHA-256 ของไฟล์ทั้งหมดในแอป ใส่ให้ตอน build */
declare const __APP_VERSION__: string;
declare const __APP_FILES__: Record<string, string>;

const worker = self as unknown as ServiceWorkerGlobalScope;
const CACHE_PREFIX = 'pos-files-';
const CACHE_NAME = CACHE_PREFIX + __APP_VERSION__;
const files = new Map(Object.entries(__APP_FILES__));
const SERVER_PATHS = /^\/(v1\/|healthz$|readyz$)/;

async function sha256(response: Response): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** ระหว่างทยอยปล่อย เซิร์ฟเวอร์อาจส่งไฟล์ของอีกรุ่นมา จึงเก็บเฉพาะไฟล์ที่ตรงกับรุ่นนี้ */
async function store(path: string): Promise<void> {
  const response = await fetch(new Request(path, { cache: 'reload' }));
  if (!response.ok || (await sha256(response.clone())) !== files.get(path)) {
    throw new Error(`ไฟล์ไม่ตรงรุ่น ${path}`);
  }
  await (await caches.open(CACHE_NAME)).put(path, response);
}

async function install(): Promise<void> {
  // ขาดแม้ไฟล์เดียวถือว่าติดตั้งไม่สำเร็จ รุ่นเดิมทำงานต่อ และจะลองใหม่เมื่อตรวจรุ่นครั้งหน้า
  await Promise.all([...files.keys()].map(store));
  const stored = await (await caches.open(CACHE_NAME)).keys();
  if (stored.length < files.size) throw new Error('แคชถูกลบระหว่างติดตั้ง');
}

async function removeOldCaches(): Promise<void> {
  // แคชอื่นอาจเป็นของรุ่นถัดไปที่กำลังติดตั้ง ปล่อยให้รุ่นนั้นลบเมื่อเริ่มทำงาน
  const { installing, waiting } = worker.registration;
  if (installing || waiting) return;
  const names = await caches.keys();
  await Promise.all(
    names
      .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map((name) => caches.delete(name)),
  );
}

worker.addEventListener('install', (event) => event.waitUntil(install()));
worker.addEventListener('activate', (event) => event.waitUntil(removeOldCaches()));

worker.addEventListener('message', (event) => {
  if (event.data === 'activate') void worker.skipWaiting();
});

worker.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== worker.location.origin) return;
  if (SERVER_PATHS.test(url.pathname)) return;

  const isKnown = files.has(url.pathname);
  if (!isKnown && request.mode !== 'navigate') return;
  const path = isKnown ? url.pathname : '/index.html';
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(path, { ignoreVary: true });
      if (cached) return cached;
      // ไฟล์หายจากแคช ใช้จากเซิร์ฟเวอร์ไปก่อน แล้วเก็บกลับเข้าแคช
      if (files.has(path)) event.waitUntil(store(path).catch(() => {}));
      return fetch(request);
    })(),
  );
});
