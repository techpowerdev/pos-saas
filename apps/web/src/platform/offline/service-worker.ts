// ทำให้แอปเปิดได้ตอนไม่มีเน็ต (ADR A3-02) ไฟล์นี้ build แยกโดย service-worker-plugin.ts

/** รหัสรุ่นและไฟล์ทั้งหมดของแอป ใส่ให้ตอน build */
declare const __APP_VERSION__: string;
declare const __APP_FILES__: string[];

const worker = self as unknown as ServiceWorkerGlobalScope;
const cachePrefix = 'pos-files-';
const cacheName = cachePrefix + __APP_VERSION__;
const files = new Set(__APP_FILES__);
const serverPaths = /^\/(v1\/|healthz$|readyz$)/;

worker.addEventListener('install', (event) => {
  // โหลดไม่ครบแม้ไฟล์เดียวถือว่าติดตั้งไม่สำเร็จ รุ่นเดิมทำงานต่อ
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) =>
        cache.addAll([...files].map((path) => new Request(path, { cache: 'reload' }))),
      ),
  );
});

worker.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith(cachePrefix) && name !== cacheName)
            .map((name) => caches.delete(name)),
        ),
      ),
  );
});

worker.addEventListener('message', (event) => {
  if (event.data === 'activate') void worker.skipWaiting();
});

worker.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== worker.location.origin) return;
  if (serverPaths.test(url.pathname)) return;

  const isKnown = files.has(url.pathname);
  if (!isKnown && request.mode !== 'navigate') return;
  const path = isKnown ? url.pathname : '/index.html';
  event.respondWith(
    caches
      .open(cacheName)
      .then((cache) => cache.match(path, { ignoreVary: true }))
      .then((cached) => cached ?? fetch(request)),
  );
});
