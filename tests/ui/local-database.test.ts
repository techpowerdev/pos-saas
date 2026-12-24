import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type BrowserContext, chromium, type Page } from 'playwright';
import { build, type PreviewServer, preview } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { StorageTestApi } from '../../apps/web/src/storage-test.tsx';

declare global {
  var storageTest: StorageTestApi;
}

const root = fileURLToPath(new URL('../../apps/web', import.meta.url));
let workDir: string;
let server: PreviewServer | undefined;
let port = 0;
let profile: string;
let context: BrowserContext;
let page: Page;

const releaseDir = (name: string) => join(workDir, name);

/** build หน้าทดสอบสองรุ่นที่เนื้อหาต่างกัน เพื่อลองอัปเดตและย้อนรุ่นแอป */
async function buildRelease(name: string): Promise<void> {
  await build({
    root,
    mode: 'storage-test',
    logLevel: 'error',
    build: { outDir: releaseDir(name) },
    plugins: [
      {
        name: 'release-name',
        transformIndexHtml: (html) => html.replace('<body>', `<body data-release="${name}">`),
      },
    ],
  });
}

async function startServer(release = 'one'): Promise<void> {
  server = await preview({
    root,
    mode: 'storage-test',
    logLevel: 'error',
    build: { outDir: releaseDir(release) },
    preview: { port, strictPort: port !== 0 },
  });
  // ข้อมูลในเครื่องผูกกับที่อยู่เว็บ จึงต้องใช้พอร์ตเดิมทุกครั้ง
  port = Number(new URL(server.resolvedUrls?.local[0] ?? '').port);
}

async function stopServer(): Promise<void> {
  await server?.close();
  server = undefined;
}

async function openPage(): Promise<Page> {
  const opened = await context.newPage();
  await opened.goto(`http://localhost:${port}/storage-test.html`);
  await opened.getByText('พร้อมทดสอบ').waitFor();
  return opened;
}

async function openBrowser(): Promise<void> {
  context = await chromium.launchPersistentContext(profile);
  context.setDefaultTimeout(10_000);
  page = await openPage();
}

async function browserProcess(): Promise<number> {
  const session = await context.browser()?.newBrowserCDPSession();
  const info = await session?.send('SystemInfo.getProcessInfo');
  const pid = info?.processInfo.find(({ type }) => type === 'browser')?.id;
  if (!pid) throw new Error('หาโปรเซสของเบราว์เซอร์ไม่พบ');
  return pid;
}

const waitForOfflineReady = () =>
  page.evaluate(async () => void (await navigator.serviceWorker.ready));

const summary = (target = page) => target.getByRole('list', { name: 'ผลที่อ่านจากเครื่อง' });

/** ลำดับของงานทั้งหมดที่ยังไม่ส่งของเครื่องปัจจุบัน */
const pendingSeqs = (target = page) =>
  target.evaluate(async () => {
    const database = await storageTest.openCurrentDevice();
    if (!database) return null;
    const pending = await storageTest.readPending(database, 100_000);
    database.close();
    return pending.map(({ seq }) => seq);
  });

const upTo = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'pos-storage-'));
  await buildRelease('one');
  await buildRelease('two');
});

afterAll(async () => {
  await rm(workDir, { recursive: true, force: true });
});

beforeEach(async () => {
  profile = await mkdtemp(join(workDir, 'profile-'));
  await startServer();
  await openBrowser();
});

afterEach(async () => {
  await context.close();
  await stopServer();
});

describe('ใช้ตอนไม่มีเน็ต', () => {
  it('ปิดเซิร์ฟเวอร์และเปิดเบราว์เซอร์ใหม่แล้วยังเห็นสินค้าครบ 2,000 รายการ', async () => {
    await page.getByRole('button', { name: 'เติมสินค้า 2,000 รายการ' }).click();
    await summary().getByText('สินค้า 2000 รายการ').waitFor();
    await waitForOfflineReady();
    await context.close();
    await stopServer();

    await openBrowser();
    await summary().getByText('สินค้า 2000 รายการ').waitFor();
    expect(await page.evaluate(() => fetch('/v1/anything').then(Boolean, () => false))).toBe(false);
  });

  it('บันทึก 1,000 งานแล้วเปิดเบราว์เซอร์ใหม่ งานอยู่ครบและลำดับต่อเนื่อง', async () => {
    await waitForOfflineReady();
    await stopServer();
    await page.getByRole('button', { name: 'บันทึก 1,000 งาน' }).click();
    await summary().getByText('งานรอส่ง 1000 งาน').waitFor();
    await context.close();

    await openBrowser();
    expect(await pendingSeqs()).toEqual(upTo(1000));
  }, 60_000);

  it('รุ่นใหม่รอจนกดเปลี่ยน และย้อนกลับรุ่นเดิมได้โดยงานอยู่ครบ', async () => {
    const release = () => page.locator('body').getAttribute('data-release');
    const checkForUpdate = () =>
      page.evaluate(async () => void (await (await navigator.serviceWorker.ready).update()));
    await waitForOfflineReady();
    // หน้าที่เปิดครั้งแรกสุดยังมาจากเซิร์ฟเวอร์ ตั้งแต่ครั้งที่สองจึงมาจากในเครื่อง
    await page.reload();
    await page.getByRole('button', { name: 'บันทึก 1 งาน' }).click();
    await summary().getByText('งานรอส่ง 1 งาน').waitFor();

    for (const [from, to] of [
      ['one', 'two'],
      ['two', 'one'],
    ] as const) {
      await stopServer();
      await startServer(to);
      await checkForUpdate();
      const apply = page.getByRole('button', { name: 'เปลี่ยนรุ่น' });
      await apply.waitFor();
      await page.reload();
      expect(await release()).toBe(from);

      await apply.click();
      await page.locator(`body[data-release="${to}"]`).waitFor();
      await summary().getByText('งานรอส่ง 1 งาน').waitFor();
      expect(await page.evaluate(async () => (await caches.keys()).length)).toBe(1);
    }
  });
});

describe('บันทึกงาน', () => {
  it('ทุก transaction ที่เขียนใช้โหมด strict', async () => {
    const durability = await page.evaluate(async () => {
      const seen: string[] = [];
      const original = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...args) {
        const transaction = original.apply(this, args);
        if (transaction.mode === 'readwrite') {
          seen.push(`${this.name.slice(0, 7)} ${transaction.durability}`);
        }
        return transaction;
      };
      const database = await storageTest.enrollDevice(storageTest.testDevice(2));
      await storageTest.applyPull(database, storageTest.emptyPull(0, 1));
      await storageTest.recordOperations(database, [storageTest.testSale(crypto.randomUUID())]);
      return seen;
    });
    expect(durability).toEqual([
      'pos-019 strict',
      'pos-app strict',
      'pos-019 strict',
      'pos-019 strict',
    ]);
  });

  it('บังคับปิดเบราว์เซอร์ทันทีหลังบันทึก 20 ครั้ง งานอยู่ครบ', async () => {
    for (let round = 1; round <= 20; round += 1) {
      const pid = await browserProcess();
      await page.evaluate(async () => {
        const database = await storageTest.openCurrentDevice();
        if (!database) throw new Error('ยังไม่ได้จับคู่');
        await storageTest.recordOperations(database, [storageTest.testSale(crypto.randomUUID())]);
      });
      const closed = context.waitForEvent('close');
      // SIGKILL เบราว์เซอร์จึงไม่มีโอกาสเก็บงานก่อนปิด
      process.kill(pid, 'SIGKILL');
      await closed;
      await openBrowser();
      expect(await pendingSeqs()).toEqual(upTo(round));
    }
  }, 120_000);

  it('ผิดพลาดกลางชุดแล้วไม่เหลือข้อมูลครึ่งเดียว', async () => {
    const result = await page.evaluate(async () => {
      const { openCurrentDevice, recordOperations, testSale } = storageTest;
      const database = await openCurrentDevice();
      if (!database) return null;
      const first = testSale(crypto.randomUUID());
      await recordOperations(database, [first]);
      const code = await recordOperations(database, [
        testSale(crypto.randomUUID()),
        { ...first, payload: { changed: true } },
      ]).catch((error) => error.code);
      const [next] = await recordOperations(database, [testSale(crypto.randomUUID())]);
      return { code, nextSeq: next?.seq };
    });
    expect(result).toEqual({ code: 'operation_conflict', nextSeq: 2 });
    expect(await pendingSeqs()).toEqual([1, 2]);
  });

  it('สองแท็บบันทึกพร้อมกันแล้วลำดับไม่ซ้ำ', async () => {
    const other = await openPage();
    const record = (target: Page) =>
      target.evaluate(async () => {
        const database = await storageTest.openCurrentDevice();
        if (!database) return;
        for (let n = 0; n < 100; n += 1) {
          await storageTest.recordOperations(database, [storageTest.testSale(crypto.randomUUID())]);
        }
      });
    await Promise.all([record(page), record(other)]);
    expect(await pendingSeqs()).toEqual(upTo(200));
  });

  it('สั่งรหัสงานเดิมซ้ำได้งานเดียว แม้ลำดับช่องในเนื้อหาต่างกัน', async () => {
    const seqs = await page.evaluate(async () => {
      const { openCurrentDevice, recordOperations, testSale } = storageTest;
      const database = await openCurrentDevice();
      if (!database) return null;
      const sale = { ...testSale(crypto.randomUUID()), payload: { a: 1, b: { c: 2, d: 3 } } };
      const again = { ...sale, payload: { b: { d: 3, c: 2 }, a: 1 } };
      const saved = await Promise.all([
        recordOperations(database, [sale]),
        recordOperations(database, [sale, again]),
      ]);
      return saved.flat().map(({ seq }) => seq);
    });
    expect(seqs).toEqual([1, 1, 1]);
    expect(await pendingSeqs()).toEqual([1]);
  });

  it('แก้ตะกร้าระหว่างรอบันทึก ไม่เปลี่ยนเนื้อหาที่บันทึก', async () => {
    const payload = await page.evaluate(async () => {
      const { openCurrentDevice, recordOperations, testSale } = storageTest;
      const database = await openCurrentDevice();
      if (!database) return null;
      const cart = { total: 100 };
      const saving = recordOperations(database, [
        { ...testSale(crypto.randomUUID()), payload: cart },
      ]);
      cart.total = 999;
      return (await saving)[0]?.payload;
    });
    expect(payload).toEqual({ total: 100 });
  });

  // จำลองผลที่เบราว์เซอร์ให้ตอนพื้นที่เต็ม เพราะ Chromium ไม่ยอมให้ชุดทดสอบลดโควตา
  it('พื้นที่เต็มแล้วแจ้งว่าบันทึกไม่ได้ และงานเดิมอยู่ครบ', async () => {
    const results = await page.evaluate(async () => {
      const { openCurrentDevice, recordOperations, testSale } = storageTest;
      const database = await openCurrentDevice();
      if (!database) return null;
      const record = () =>
        recordOperations(database, [testSale(crypto.randomUUID())]).then(
          ([saved]) => saved?.seq,
          (error) => error.code,
        );
      const before = await record();
      // การเขียนสุดท้ายผ่านแล้ว แต่เบราว์เซอร์ยกเลิกตอนจะบันทึกลงดิสก์
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        const request = original.apply(this, args);
        request.addEventListener('success', () => {
          const error = new DOMException('', 'QuotaExceededError');
          Object.defineProperty(this.transaction, 'error', { value: error });
          this.transaction.abort();
        });
        return request;
      };
      const full = await record();
      IDBObjectStore.prototype.put = original;
      return [before, full, await record()];
    });
    expect(results).toEqual([1, 'storage_full', 2]);
    expect(await pendingSeqs()).toEqual([1, 2]);
  });
});

describe('รับข้อมูลร้าน', () => {
  it('หลุดกลางทางแล้วรับต่อจากจุดเดิม และยังไม่พร้อมขายจนกว่าจะครบ', async () => {
    const steps = await page.evaluate(async () => {
      const { applyPull, catalogPages, openCurrentDevice, readCatalog, readPullProgress } =
        storageTest;
      const [first, second, third] = catalogPages(30, 10);
      const count = async () => {
        const database = await openCurrentDevice();
        if (!database) return null;
        const { products } = await readCatalog(database);
        const progress = await readPullProgress(database);
        database.close();
        return { products: products.length, ...progress };
      };
      const apply = async (response: unknown) => {
        const database = await openCurrentDevice();
        if (!database) return null;
        const result = await applyPull(database, response).catch((error) => error.code);
        database.close();
        return typeof result === 'string' ? result : count();
      };
      return [
        await count(),
        await apply(first),
        await apply(third), // ข้ามชุดที่สอง
        await apply({ ...second, products: [{ id: 'ผิด' }] }),
        await apply(first), // ส่งซ้ำ
        await apply(second),
        await apply(third),
      ];
    });
    expect(steps).toEqual([
      { products: 0, cursor: 0, complete: false },
      { products: 10, cursor: 10, complete: false },
      { products: 10, cursor: 10, complete: false },
      'invalid_data',
      { products: 10, cursor: 10, complete: false },
      { products: 20, cursor: 20, complete: false },
      { products: 30, cursor: 30, complete: true },
    ]);
  });

  it('แก้และเลิกขายสินค้า แล้วเครื่องแทนที่และลบตาม ส่วนต้นทุนไม่ถูกเก็บ', async () => {
    const stored = await page.evaluate(async () => {
      const { applyPull, catalogPages, emptyPull, openCurrentDevice, readCatalog, testProduct } =
        storageTest;
      const database = await openCurrentDevice();
      if (!database) return null;
      for (const response of catalogPages(3, 10)) await applyPull(database, response);
      const archivedAt = '2026-12-24T00:00:00Z';
      const link = { rev: 4, productId: testProduct(1).id, groupId: testProduct(2).id };
      await applyPull(database, {
        ...emptyPull(3, 6),
        products: [
          { ...testProduct(1, 5), name: 'ชื่อใหม่', costSatang: 777_777 },
          { ...testProduct(2, 6), archivedAt },
        ],
        productCosts: [{ costSatang: 777_777 }],
        productModifierGroups: [{ ...link, archivedAt: null, sortOrder: 0 }],
      });
      const linked = (await readCatalog(database)).productModifierGroups.length;
      await applyPull(database, {
        ...emptyPull(6, 7),
        productModifierGroups: [{ ...link, rev: 7, archivedAt, sortOrder: 0 }],
      });
      const catalog = await readCatalog(database);
      const everything = await Promise.all(database.tables.map((table) => table.toArray()));
      return {
        names: catalog.products.map(({ name }) => name),
        linked: [linked, catalog.productModifierGroups.length],
        hasCost: /cost|777777/i.test(JSON.stringify(everything)),
      };
    });
    expect(stored).toEqual({
      names: ['ชื่อใหม่', 'สินค้าสมมติ 3'],
      linked: [1, 0],
      hasCost: false,
    });
  });

  it('ไม่รับข้อมูลของร้านอื่น', async () => {
    const code = await page.evaluate(async () => {
      const { applyPull, emptyPull, openCurrentDevice, testDevice } = storageTest;
      const database = await openCurrentDevice();
      if (!database) return null;
      const response = { ...emptyPull(0, 1), shopId: testDevice(1, 2).shopId };
      return applyPull(database, response).catch((error) => error.code);
    });
    expect(code).toBe('wrong_shop');
  });
});

describe('จับคู่และรุ่นของแอป', () => {
  it('จับคู่ร้านใหม่แล้วข้อมูลไม่ปนกัน และงานที่ยังไม่ส่งของเดิมยังอยู่', async () => {
    const result = await page.evaluate(async () => {
      const { applyPull, catalogPages, countPending, enrollDevice, readCatalog, readShop } =
        storageTest;
      const old = await enrollDevice(storageTest.testDevice(1, 1));
      for (const response of catalogPages(5, 10)) await applyPull(old, response);
      await storageTest.recordOperations(old, [storageTest.testSale(crypto.randomUUID())]);
      old.close();

      const added = await enrollDevice(storageTest.testDevice(2, 2));
      const fresh = [(await readCatalog(added)).products.length, await countPending(added)];
      added.close();
      const current = await storageTest.openCurrentDevice();
      const shopId = current && (await readShop(current)).device.shopId;

      const conflict = await enrollDevice(storageTest.testDevice(1, 2)).catch(
        (error) => error.code,
      );
      const again = await enrollDevice(storageTest.testDevice(1, 1));
      const kept = [(await readCatalog(again)).products.length, await countPending(again)];
      return { fresh, isNewShop: shopId === storageTest.testDevice(2, 2).shopId, conflict, kept };
    });
    expect(result).toEqual({
      fresh: [0, 0],
      isNewShop: true,
      conflict: 'enrollment_conflict',
      kept: [5, 1],
    });
  });

  it('ข้อมูลถูกล้างแล้วบอกว่าต้องจับคู่ใหม่ ไม่ให้บันทึกลงฐานเปล่า', async () => {
    const result = await page.evaluate(async () => {
      const { openCurrentDevice, recordOperations, testDevice, testSale } = storageTest;
      const database = await openCurrentDevice();
      if (!database) return null;
      await database.delete({ disableAutoOpen: false });
      const code = await recordOperations(database, [testSale(crypto.randomUUID())]).catch(
        (error) => error.code,
      );
      database.close();
      const names = (await indexedDB.databases()).map(({ name }) => name);
      return {
        code,
        current: await openCurrentDevice(),
        recreated: names.includes(`pos-${testDevice().deviceId}`),
      };
    });
    expect(result).toMatchObject({ code: 'not_enrolled', current: null });
  });

  it('แอปรุ่นถัดไปเพิ่มที่เก็บได้ แท็บเก่าหยุดใช้ และย้อนกลับแล้วบันทึกต่อได้', async () => {
    await page.getByRole('button', { name: 'บันทึก 1 งาน' }).click();
    await summary().getByText('งานรอส่ง 1 งาน').waitFor();
    const next = await context.newPage();
    await next.route('**/blank', (route) => route.fulfill({ body: 'ว่าง' }));
    await next.goto(`http://localhost:${port}/blank`);

    const kept = await next.evaluate(async () => {
      const names = (await indexedDB.databases()).map(({ name }) => name ?? '');
      const request = indexedDB.open(names.find((name) => name !== 'pos-app') ?? '', 20);
      request.onupgradeneeded = () => request.result.createObjectStore('heldBills');
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('แท็บเก่าไม่ปล่อยฐานข้อมูล'));
      });
      const all = database.transaction('operations').objectStore('operations').count();
      const count = await new Promise((resolve) => {
        all.onsuccess = () => resolve(all.result);
      });
      database.close();
      return count;
    });
    expect(kept).toBe(1);
    await page.getByText('มีแท็บรุ่นใหม่กว่าเปิดอยู่').waitFor();
    await page.getByRole('button', { name: 'บันทึก 1 งาน' }).click();
    await page.getByText('ผิดพลาด: storage_failed').waitFor();

    await page.reload();
    await summary().getByText('งานรอส่ง 1 งาน').waitFor();
    await page.getByRole('button', { name: 'บันทึก 1 งาน' }).click();
    await summary().getByText('งานรอส่ง 2 งาน').waitFor();
  });

  it('โครงข้อมูลที่ร้านใช้อยู่ไม่ถูกแก้หรือลบ (เพิ่มได้อย่างเดียว)', async () => {
    const stores = await page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      const native = database?.backendDB() as IDBDatabase;
      const transaction = native.transaction([...native.objectStoreNames]);
      return Object.fromEntries(
        [...native.objectStoreNames].map((name) => {
          const store = transaction.objectStore(name);
          return [name, [store.keyPath, ...store.indexNames].flat().join(' ')];
        }),
      );
    });
    expect(stores).toMatchObject({
      state: 'key',
      shops: 'id',
      taxProfiles: 'id',
      branches: 'id',
      registers: 'id',
      staff: 'id',
      categories: 'id',
      products: 'id',
      productBarcodes: 'id',
      modifierGroups: 'id',
      modifiers: 'id',
      productModifierGroups: 'productId groupId',
      operations: 'seq entityId opId pendingSeq',
    });
  });
});
