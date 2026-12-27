import { mkdtemp, readdir, readFile, rm, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shiftCloseSchema } from '@pos/core';
import { type BrowserContext, chromium, type Page } from 'playwright';
import { build, type PreviewServer, preview } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StorageTestApi } from '../../apps/web/src/storage-test.tsx';
import type { TableAction } from '../../apps/web/src/table-test-data.ts';

declare global {
  var storageTest: StorageTestApi;
}

const root = fileURLToPath(new URL('../../apps/web', import.meta.url));
const EMPTY_CART = { lines: [], channel: 'takeaway', discount: null, approval: null };

let workDir: string;
let server: PreviewServer | undefined;
let port = 0;
let profile: string;
let context: BrowserContext;
let page: Page;

const releaseDir = (name: string) => join(workDir, name);

/** แทรกก่อนส่งแต่ละไฟล์ เพื่อหน่วงหรือส่งไฟล์ของรุ่นอื่น คืนเนื้อหาเมื่อไม่ต้องการไฟล์ปกติ */
type Intercept = (path: string) => Promise<Buffer | undefined>;

/** build หน้าทดสอบหลายรุ่นที่เนื้อหาต่างกัน เพื่อลองอัปเดตและย้อนรุ่นแอป */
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

async function startServer(release = 'one', intercept?: Intercept): Promise<void> {
  server = await preview({
    root,
    mode: 'storage-test',
    logLevel: 'error',
    build: { outDir: releaseDir(release) },
    preview: { port, strictPort: port !== 0 },
    plugins: [
      {
        name: 'intercept',
        configurePreviewServer: ({ middlewares }) => {
          middlewares.use(async (request, response, next) => {
            const body = await intercept?.(request.url ?? '');
            if (body) response.setHeader('content-type', 'text/html').end(body);
            else next();
          });
        },
      },
    ],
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
  await opened.getByText(/แท็บนี้ออกเลขบิลได้|แอปเปิดอยู่ในอีกแท็บ/).waitFor();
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

/** บันทึก 1 งาน แล้วปิดด้วย SIGKILL ทันที เบราว์เซอร์จึงไม่มีโอกาสเก็บงานก่อนปิด */
async function recordAndKill({ waitMs = 0 } = {}): Promise<void> {
  const pid = await browserProcess();
  await page.evaluate(async () => {
    const database = await storageTest.openCurrentDevice();
    if (!database) throw new Error('ยังไม่ได้จับคู่');
    await storageTest.recordOperations(database, [storageTest.testSale(crypto.randomUUID())]);
  });
  await page.waitForTimeout(waitMs);
  const closed = context.waitForEvent('close');
  process.kill(pid, 'SIGKILL');
  await closed;
}

/**
 * ตัดเนื้อหาของรายการสุดท้ายในไฟล์ log ของ LevelDB ให้เหลือแค่ส่วนหัว 7 ไบต์
 * เหมือนถูกปิดระหว่างที่เบราว์เซอร์เขียนสองส่วนนี้ ซึ่งเกิดเองได้น้อยมาก
 */
async function cutLastLogRecord(): Promise<void> {
  const folder = join(profile, 'Default/IndexedDB');
  const name = (await readdir(folder, { recursive: true })).find((path) => path.endsWith('.log'));
  if (!name) throw new Error('เบราว์เซอร์ไม่ได้เก็บ IndexedDB ด้วย LevelDB แล้ว ต้องทบทวนข้อทดสอบนี้');
  const file = join(folder, name);
  const log = await readFile(file);
  let last = 0;
  for (let next = 0; next < log.length; next += 7 + log.readUInt16LE(next + 4)) last = next;
  await truncate(file, last + 7);
}

const waitForOfflineReady = () =>
  page.evaluate(async () => void (await navigator.serviceWorker.ready));

const release = (target = page) => target.locator('body').getAttribute('data-release');
const updateButton = (target = page) => target.getByRole('button', { name: 'เปลี่ยนรุ่น' });

/** เปลี่ยนรุ่นบนเซิร์ฟเวอร์ แล้วให้เบราว์เซอร์ตรวจพบ โดยไม่รอให้ติดตั้งเสร็จ */
async function deploy(name: string, intercept?: Intercept): Promise<void> {
  await stopServer();
  await startServer(name, intercept);
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    registration.update().catch(() => {});
  });
}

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
  // ใช้ React แบบที่ปล่อยจริง แบบตอนพัฒนาจับคู่เครื่องสองรอบ และรอบหลังอาจเขียนระหว่างทดสอบ
  vi.stubEnv('NODE_ENV', 'production');
  await buildRelease('one');
  await buildRelease('two');
  await buildRelease('three');
  vi.unstubAllEnvs();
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
    // ข้อนี้ตรวจว่างานอยู่ครบ ไม่ได้วัดความเร็ว ดิสก์ของเครื่องทดสอบบางเครื่องเขียนช้าเกิน 10 วินาที
    await summary().getByText('งานรอส่ง 1000 งาน').waitFor({ timeout: 40_000 });
    await context.close();

    await openBrowser();
    expect(await pendingSeqs()).toEqual(upTo(1000));
  }, 60_000);

  it('รุ่นใหม่รอจนกดเปลี่ยน และย้อนกลับรุ่นเดิมได้โดยงานอยู่ครบ', async () => {
    await waitForOfflineReady();
    // หน้าที่เปิดครั้งแรกสุดยังมาจากเซิร์ฟเวอร์ ตั้งแต่ครั้งที่สองจึงมาจากในเครื่อง
    await page.reload();
    await page.getByRole('button', { name: 'บันทึก 1 งาน' }).click();
    await summary().getByText('งานรอส่ง 1 งาน').waitFor();

    for (const [from, to] of [
      ['one', 'two'],
      ['two', 'one'],
    ] as const) {
      await deploy(to);
      await updateButton().waitFor();
      await page.reload();
      expect(await release()).toBe(from);

      await updateButton().click();
      await page.locator(`body[data-release="${to}"]`).waitFor();
      await summary().getByText('งานรอส่ง 1 งาน').waitFor();
      expect(await page.evaluate(async () => (await caches.keys()).length)).toBe(1);
    }
  });

  it.each(['three', 'one'])(
    'กดเปลี่ยนรุ่นขณะรุ่น %s กำลังดาวน์โหลด แล้วรุ่นนั้นยังเปิดตอนไม่มีเน็ตได้',
    async (next) => {
      await waitForOfflineReady();
      await page.reload();
      await deploy('two');
      await updateButton().waitFor();

      let requested = 0;
      const { promise: gate, resolve: finishDownload } = Promise.withResolvers<undefined>();
      await deploy(next, async (path) => {
        if (path === '/sw.js') return undefined;
        requested += 1;
        return gate;
      });
      await expect.poll(() => requested).toBeGreaterThan(0);
      await updateButton().click();
      await page.locator('body[data-release="two"]').waitFor();
      finishDownload(undefined);
      await updateButton().click();
      await page.locator(`body[data-release="${next}"]`).waitFor();

      await stopServer();
      await page.reload();
      expect(await release()).toBe(next);
      expect(await page.evaluate(async () => (await caches.keys()).length)).toBe(1);
    },
  );

  it('แท็บที่สองกดเปลี่ยนรุ่นหลังแท็บแรกแล้วได้รุ่นใหม่เหมือนกัน', async () => {
    await waitForOfflineReady();
    await page.reload();
    const other = await openPage();
    await deploy('two');
    await updateButton(other).waitFor();
    for (const tab of [page, other]) {
      await updateButton(tab).click();
      await tab.locator('body[data-release="two"]').waitFor();
    }
  });

  it('เซิร์ฟเวอร์ส่งไฟล์คนละรุ่นปนกัน แอปไม่เก็บไว้ และติดตั้งได้เมื่อรุ่นตรงกัน', async () => {
    await context.close();
    await stopServer();
    const html = await readFile(join(releaseDir('two'), 'storage-test.html'));
    await startServer('one', async (path) => (path.endsWith('.html') ? html : undefined));
    profile = await mkdtemp(join(workDir, 'profile-'));
    context = await chromium.launchPersistentContext(profile);
    page = await context.newPage();
    await page.goto(`http://localhost:${port}/storage-test.html`);
    const states = await page.evaluate(async () => {
      // แอปสั่งติดตั้งเองตอนเปิดหน้า รอบนั้นอาจเพิ่งล้มพอดีและยังเก็บไม่เสร็จ จึงสั่งใหม่จนเห็นตัวที่กำลังติดตั้ง
      for (;;) {
        const registration = await navigator.serviceWorker.register('/sw.js');
        const worker = registration.installing;
        if (worker) {
          return new Promise((resolve) => {
            worker.addEventListener('statechange', () => resolve(worker.state));
          });
        }
        if (registration.waiting || registration.active) return 'ติดตั้งแล้ว';
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(states).toBe('redundant');

    await stopServer();
    await startServer('one');
    await page.reload();
    await waitForOfflineReady();
    await stopServer();
    await page.reload();
    expect(await release()).toBe('one');
  });

  it('ไฟล์หายจากแคชแล้วเก็บกลับเองเมื่อมีเน็ต', async () => {
    await waitForOfflineReady();
    const cached = () =>
      page.evaluate(async () => {
        const [name = ''] = await caches.keys();
        return (await (await caches.open(name)).keys()).length;
      });
    const total = await cached();
    await page.evaluate(async () => {
      const [name = ''] = await caches.keys();
      const cache = await caches.open(name);
      for (const request of await cache.keys()) await cache.delete(request);
    });
    await page.reload();
    await expect.poll(cached).toBe(total);
    await stopServer();
    await page.reload();
    await page.getByText('พร้อมทดสอบ').waitFor();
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
      const [first] = storageTest.catalogPages(1, 1);
      await storageTest.applyPull(database, { ...first, deviceId: storageTest.testId(1, 2) });
      await storageTest.recordOperations(database, [storageTest.testSale(crypto.randomUUID())]);
      return seen;
    });
    expect(durability).toEqual([
      'pos-019 strict', // เครื่องใหม่
      'pos-019 strict', // ปิดเครื่องเดิม
      'pos-app strict',
      'pos-019 strict', // ข้อมูลร้าน
      'pos-019 strict', // งาน
    ]);
  });

  it('บังคับปิดเบราว์เซอร์ทันทีหลังบันทึก 20 ครั้ง งานอยู่ครบ', async () => {
    for (let round = 1; round <= 20; round += 1) {
      await recordAndKill();
      await openBrowser();
      expect(await pendingSeqs()).toEqual(upTo(round));
    }
  }, 120_000);

  it('ปิดขณะเบราว์เซอร์เขียนไฟล์ค้าง แล้วบันทึกต่อ งานอยู่ครบ', async () => {
    // Chromium รุ่น 158 และเก่ากว่าเขียนต่อท้ายส่วนที่ขาด แล้วลบฐานทั้งหมดตอนเปิดครั้งถัดไป
    // รอให้การเก็บกวาดหลังบันทึกลงไฟล์ก่อน ไม่งั้นรายการที่ถูกตัดคือตัวงานเอง
    await recordAndKill({ waitMs: 500 });
    await cutLastLogRecord();
    await openBrowser();
    expect(await pendingSeqs()).toEqual([1]);
    await recordAndKill();
    await openBrowser();
    expect(await pendingSeqs()).toEqual([1, 2]);
  });

  it('บิลที่ทำอยู่อยู่ครบหลังบังคับปิดเบราว์เซอร์ และได้ค่าล่าสุดแม้สั่งบันทึกรัว', async () => {
    const readCart = () =>
      page.evaluate(async () => {
        const database = await storageTest.openCurrentDevice();
        return database && storageTest.readCart(database);
      });
    expect(await readCart()).toEqual(EMPTY_CART);
    const pid = await browserProcess();
    const { last, readBack } = await page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      const carts = Array.from({ length: 30 }, (_, index) => ({
        lines: [storageTest.testCartLine(index + 1)],
        channel: index % 2 === 0 ? ('takeaway' as const) : ('dine_in' as const),
        discount: { type: 'amount' as const, satang: index + 1 },
        approval: {
          grossSatang: 100,
          discountSatang: index + 1,
          approvedBy: 'owner',
          approvedAt: '2026-12-25T03:00:00.000Z',
        },
      }));
      const saving = carts.map((cart) => storageTest.saveCart(database, cart));
      // อ่านทันทีโดยไม่รอการบันทึก เหมือนออกจากหน้าขายแล้วกลับเข้ามา
      const readBack = await storageTest.readCart(database);
      await Promise.all(saving);
      return { last: carts.at(-1), readBack };
    });
    expect(readBack).toEqual(last);
    const closed = context.waitForEvent('close');
    process.kill(pid, 'SIGKILL');
    await closed;
    await openBrowser();
    expect(await readCart()).toEqual(last);
    expect(await pendingSeqs()).toEqual([]);
  });

  it('เปลี่ยนเครื่องแล้ว ฐานเดิมไม่รับบิลที่ทำอยู่ และเครื่องใหม่เริ่มด้วยบิลว่าง', async () => {
    const result = await page.evaluate(async () => {
      const { enrollDevice, openCurrentDevice, readCart, saveCart, testCartLine } = storageTest;
      const old = await openCurrentDevice();
      if (!old) return null;
      const cart = { channel: 'dine_in', discount: null, approval: null } as const;
      await saveCart(old, { ...cart, lines: [testCartLine(1)] });
      const next = await enrollDevice(storageTest.testDevice(2));
      const code = await saveCart(old, { ...cart, lines: [testCartLine(2)] }).catch(
        (error) => error.code,
      );
      return { code, next: await readCart(next) };
    });
    expect(result).toEqual({
      code: 'device_replaced',
      next: EMPTY_CART,
    });
  });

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

  describe('เลขคิว', () => {
    /** ร้านตัดวันตีสี่ เครื่องนี้อยู่จุดคิดเงิน `code` */
    const openRegister = (code: string) =>
      page.evaluate(async (register) => {
        const { applyPull, catalogPages, openCurrentDevice, testRegister } = storageTest;
        const database = await openCurrentDevice();
        const [first] = catalogPages(1, 1);
        if (!database || !first) throw new Error('ยังไม่ได้จับคู่');
        await applyPull(database, {
          ...first,
          shops: first.shops.map((shop) => ({ ...shop, dayCutover: '04:00:00' })),
          registers: [testRegister(register)],
        });
      }, code);
    /** ปิดบิลหนึ่งใบต่อหนึ่งเวลา เหมือนที่ B5 จะทำ */
    const sell = (times: string[], target = page) =>
      target.evaluate(async (soldTimes) => {
        const { openCurrentDevice, recordOperations, takeQueueNo, testSale } = storageTest;
        const database = await openCurrentDevice();
        if (!database) throw new Error('ยังไม่ได้จับคู่');
        const { state, operations, shops, registers } = database;
        const numbers: string[] = [];
        for (const time of soldTimes) {
          await database.transaction('rw', [state, operations, shops, registers], async () => {
            numbers.push(await takeQueueNo(database, new Date(time)));
            await recordOperations(database, [testSale(crypto.randomUUID())]);
          });
        }
        return numbers;
      }, times);

    it('เริ่มที่ 1 ทุกวันที่ขายตามเวลาตัดวัน และนับต่อหลังบังคับปิดเบราว์เซอร์', async () => {
      await openRegister('01');
      expect(await sell(['2026-12-24T09:00:00+07:00', '2026-12-25T03:59:59+07:00'])).toEqual([
        '1',
        '2',
      ]);
      const closed = context.waitForEvent('close');
      process.kill(await browserProcess(), 'SIGKILL');
      await closed;
      await openBrowser();
      expect(await sell(['2026-12-25T03:59:59+07:00', '2026-12-25T04:00:00+07:00'])).toEqual([
        '3',
        '1',
      ]);
    });

    it('นาฬิกาข้ามวันผิดแล้วกลับมา เลขของวันเดิมนับต่อ', async () => {
      await openRegister('01');
      const today = '2026-12-24T09:00:00+07:00';
      const tomorrow = '2026-12-25T09:00:00+07:00';
      const numbers = await sell([today, today, tomorrow, today, tomorrow]);
      expect(numbers).toEqual(['1', '2', '1', '3', '2']);
    });

    it('สองแท็บออกพร้อมกัน เลขไม่ซ้ำและไม่ข้าม', async () => {
      await openRegister('02');
      const other = await openPage();
      const times = Array.from({ length: 50 }, () => '2026-12-24T09:00:00+07:00');
      const numbers = (await Promise.all([sell(times), sell(times, other)])).flat();
      const expected = upTo(100).map((number) => `2-${number}`);
      expect(new Set(numbers)).toEqual(new Set(expected));
      expect(numbers).toHaveLength(100);
    });

    it('บิลที่บันทึกไม่สำเร็จไม่กินเลข', async () => {
      await openRegister('01');
      const time = '2026-12-24T09:00:00+07:00';
      expect(await sell([time])).toEqual(['1']);
      const code = await page.evaluate(async (soldTime) => {
        const { openCurrentDevice, recordOperations, takeQueueNo, testSale } = storageTest;
        const database = await openCurrentDevice();
        if (!database) return null;
        const { state, operations, shops, registers } = database;
        const sale = testSale(crypto.randomUUID());
        return database
          .transaction('rw', [state, operations, shops, registers], async () => {
            await takeQueueNo(database, new Date(soldTime));
            await recordOperations(database, [sale, { ...sale, payload: { changed: true } }]);
          })
          .catch((error) => error.code);
      }, time);
      expect(code).toBe('operation_conflict');
      expect(await sell([time])).toEqual(['2']);
    });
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

describe('ออกเลขบิล', () => {
  /** ฐานข้อมูลที่รับข้อมูลร้านแล้ว จึงมีชุดเลข R01A */
  const prepare = () =>
    page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      if (!database) return;
      for (const response of storageTest.catalogPages(1, 1)) {
        await storageTest.applyPull(database, response);
      }
      database.close();
    });
  /** เลขและลำดับงานของบิลที่อยู่ในเครื่อง */
  const issued = (target = page) =>
    target.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      if (!database) return null;
      const operations = await storageTest.readPending(database, 100_000);
      const last = (await database.readState('docNumbers')) ?? {};
      database.close();
      return {
        numbers: operations.flatMap(({ document }) => document?.docNo ?? []),
        // เลขในเนื้อหาที่ส่งขึ้นเซิร์ฟเวอร์ต้องตรงกับเลขที่ออก
        inPayload: operations.flatMap(({ payload }) => {
          const { document } = payload as { document?: { docNo: number } };
          return document?.docNo ?? [];
        }),
        opIds: operations.map(({ opId }) => opId),
        last: Object.values(last),
      };
    });
  const expectBills = async (count: number, target = page) => {
    const result = await issued(target);
    expect(result?.numbers).toEqual(upTo(count));
    expect(result?.inPayload).toEqual(upTo(count));
    expect(result?.last).toEqual(count ? [count] : []);
  };

  it('ออก 1,000 บิลตอนไม่มีเน็ตจากสองแท็บที่แย่งสิทธิ์กัน เลขไม่ข้ามไม่ซ้ำ และต่อจากเดิมหลังเปิดใหม่', async () => {
    await prepare();
    await waitForOfflineReady();
    const other = await openPage();
    await stopServer();
    const sell = (target: Page) =>
      target.evaluate(async () => {
        const { holdSaleTab, openCurrentDevice, recordWithDocument, testBill } = storageTest;
        const database = await openCurrentDevice();
        if (!database) return -1;
        let replaced = 0;
        let isSelling = false;
        const hold = holdSaleTab(database, ({ name }) => {
          isSelling = name === 'selling';
        });
        for (let n = 0; n < 500; n += 1) {
          const bill = testBill();
          for (;;) {
            const code = await recordWithDocument(database, bill).then(
              () => null,
              (error) => error.code,
            );
            // ทำเหมือนไม่แน่ใจว่าสำเร็จ แล้วสั่งซ้ำบางใบ
            if (code === null && n % 5 === 0) {
              await recordWithDocument(database, bill).catch(() => {});
            }
            if (code === null) break;
            if (code !== 'tab_replaced') throw new Error(code);
            replaced += 1;
            isSelling = false;
            // เว้นไม่เท่ากัน ไม่งั้นสองแท็บแย่งกันไปมาโดยไม่มีใครได้ขาย
            while (!isSelling) {
              await new Promise((resolve) => setTimeout(resolve, 50 + Math.random() * 150));
              if (!isSelling) hold.takeOver();
              await new Promise((resolve) => setTimeout(resolve, 50));
            }
          }
          // ให้อีกแท็บมีโอกาสแย่ง
          if (n % 25 === 0) await new Promise((resolve) => setTimeout(resolve, 20));
        }
        hold.release();
        return replaced;
      });
    const replaced = await Promise.all([sell(page), sell(other)]);
    expect(Math.max(...replaced)).toBeGreaterThan(0);
    await expectBills(1000);

    await context.close();
    await openBrowser();
    await page.getByRole('button', { name: 'ออกเลขบิลสมมติ 1 ใบ' }).click();
    await summary().getByText('บิล 1001 ใบ เลขล่าสุด R01A-001001').waitFor();
    await summary().getByText('เลขบิลต่อเนื่องครบ').waitFor();
    await expectBills(1001);
  }, 90_000);

  it('บันทึกไม่สำเร็จไม่กินเลข และสั่งปิดบิลเดิมซ้ำได้เลขเดิมโดยไม่ล้างบิลใหม่', async () => {
    await prepare();
    const result = await page.evaluate(async () => {
      const { openCurrentDevice, readCart, recordWithDocument, saveCart, testBill, testCartLine } =
        storageTest;
      const database = await openCurrentDevice();
      if (!database) return null;
      const cartLength = async () => (await readCart(database)).lines.length;
      await saveCart(database, {
        lines: [testCartLine(1)],
        channel: 'takeaway',
        discount: null,
        approval: null,
      });
      const bill = { ...testBill(), alsoWrite: () => database.writeState('cart', []) };
      const issue = (request: Parameters<typeof recordWithDocument>[1]) =>
        recordWithDocument(database, request).then(
          ({ document }) => document.docNo,
          (error) => error.code,
        );

      const add = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = () => {
        throw new DOMException('', 'QuotaExceededError');
      };
      const full = await issue(bill);
      IDBObjectStore.prototype.add = add;
      const late = await issue({
        ...bill,
        alsoWrite: () => Promise.reject(new Error('ล้มขั้นสุดท้าย')),
      });
      const afterFailure = await cartLength();

      const first = await issue(bill);
      const afterClose = await cartLength();
      await saveCart(database, {
        lines: [testCartLine(2)],
        channel: 'takeaway',
        discount: null,
        approval: null,
      });
      const again = await issue(bill);
      const other = testBill(bill.opId);
      return {
        failed: [full, late, afterFailure],
        saved: [first, afterClose, again, await cartLength()],
        changed: await issue({
          ...other,
          build: (document) => {
            const [sale] = other.build(document);
            return [{ ...sale, payload: { changed: true } }];
          },
        }),
        extra: await issue({
          ...bill,
          build: (document) => [...bill.build(document), storageTest.testSale(crypto.randomUUID())],
        }),
        otherType: await issue({ ...bill, docType: 'refund_slip' }),
        noSeries: await issue({ ...testBill(), docType: 'refund_slip' }),
        next: await issue(testBill()),
      };
    });
    expect(result).toEqual({
      failed: ['storage_full', 'storage_failed', 1],
      saved: [1, 0, 1, 1],
      changed: 'operation_conflict',
      extra: 'operation_conflict',
      otherType: 'operation_conflict',
      noSeries: 'no_doc_series',
      next: 2,
    });
    await expectBills(2);
    expect(await pendingSeqs()).toEqual([1, 2]);
  });

  it('แต่ละชุดเลขนับแยกกัน', async () => {
    await prepare();
    const numbers = await page.evaluate(async () => {
      const { applyPull, emptyPull, openCurrentDevice, recordWithDocument, testBill, testId } =
        storageTest;
      const database = await openCurrentDevice();
      if (!database) return null;
      const response = emptyPull(1, 1);
      const refund = { id: testId(5, 2), docType: 'refund_slip', prefix: 'V01A' };
      const docSeries = [...response.context.docSeries, refund];
      const serverTime = '2026-12-25T00:00:00Z';
      await applyPull(database, {
        ...response,
        serverTime,
        context: { ...response.context, docSeries },
      });
      const issue = async (docType: 'receipt' | 'refund_slip') => {
        const { document } = await recordWithDocument(database, { ...testBill(), docType });
        return `${document.prefix}-${document.docNo}`;
      };
      return [await issue('receipt'), await issue('refund_slip'), await issue('receipt')];
    });
    expect(numbers).toEqual(['R01A-1', 'V01A-1', 'R01A-2']);
  });

  it('บังคับปิดเบราว์เซอร์ระหว่างปิดบิล 20 ครั้ง เลขกับบิลตรงกันทุกครั้ง', async () => {
    await prepare();
    let total = 0;
    for (let round = 1; round <= 20; round += 1) {
      const pid = await browserProcess();
      let confirmed = '';
      await page.exposeFunction('confirmBill', (opId: string) => {
        confirmed = opId;
      });
      await page.evaluate(async () => {
        const database = await storageTest.openCurrentDevice();
        if (!database) return;
        const { confirmBill } = globalThis as unknown as { confirmBill(opId: string): void };
        void (async () => {
          for (;;) {
            const bill = storageTest.testBill();
            await storageTest.recordWithDocument(database, bill);
            confirmBill(bill.opId);
          }
        })();
      });
      await expect.poll(() => confirmed).not.toBe('');
      // ปิดคนละจังหวะของการบันทึกในแต่ละรอบ
      await new Promise((resolve) => setTimeout(resolve, round * 3));
      const closed = context.waitForEvent('close');
      process.kill(pid, 'SIGKILL');
      await closed;
      await openBrowser();
      const result = await issued();
      expect(result?.opIds, 'บิลที่บอกว่าบันทึกแล้วต้องอยู่ครบ').toContain(confirmed);
      expect(result?.opIds.length).toBeGreaterThan(total);
      total = result?.opIds.length ?? 0;
      await expectBills(total);
    }
  }, 120_000);

  it('เลขคิวอยู่ในบิลใบเดียวกัน สั่งซ้ำแล้วทั้งเลขบิลและเลขคิวเท่าเดิม', async () => {
    await prepare();
    const result = await page.evaluate(async () => {
      const { openCurrentDevice, recordWithDocument, takeQueueNo, testBill, testRegister } =
        storageTest;
      const database = await openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      await database.registers.put(testRegister('01'));
      const { state, operations, shops, registers } = database;
      const soldAt = new Date('2026-12-24T09:00:00+07:00');
      // ลำดับเดียวกับที่ spec บอกให้ B5 ทำ
      const close = (bill: ReturnType<typeof testBill>) =>
        database.transaction('rw', [state, operations, shops, registers], async () => {
          const existing = await operations.get({ opId: bill.opId });
          const queueNo = existing
            ? (existing.payload as { queueNo: string }).queueNo
            : await takeQueueNo(database, soldAt);
          const { document } = await recordWithDocument(database, {
            ...bill,
            build: (issued) => {
              const [sale] = bill.build(issued);
              return [{ ...sale, payload: { ...(sale.payload as object), queueNo } }];
            },
          });
          return [document.docNo, queueNo];
        });
      const bill = testBill();
      return [await close(bill), await close(bill), await close(testBill())];
    });
    expect(result).toEqual([
      [1, '1'],
      [1, '1'],
      [2, '2'],
    ]);
  });

  it('แท็บที่ถูกแย่งสิทธิ์ทับบิลที่ทำอยู่ ปิดบิลใหม่ และปิดบิลเดิมซ้ำไม่ได้', async () => {
    await prepare();
    const other = await openPage();
    const write = (target: Page, opId: string, n: number) =>
      target.evaluate(
        async ([id, line]) => {
          const { openCurrentDevice, recordWithDocument, saveCart, testBill, testCartLine } =
            storageTest;
          const database = await openCurrentDevice();
          if (!database) return null;
          const attempts = [
            saveCart(database, {
              lines: [testCartLine(line)],
              channel: 'takeaway',
              discount: null,
              approval: null,
            }),
            recordWithDocument(database, testBill(id)),
            storageTest.recordOperations(database, [storageTest.testSale(crypto.randomUUID())]),
          ];
          const codes = await Promise.all(
            attempts.map((attempt: Promise<unknown>) =>
              attempt.then(
                () => 'ok',
                (error) => error.code,
              ),
            ),
          );
          database.close();
          return codes;
        },
        [opId, n] as const,
      );
    const [opId, otherId] = [crypto.randomUUID(), crypto.randomUUID()];
    // งานที่ไม่ใช่การขาย เช่น รับสินค้าเข้า บันทึกจากแท็บไหนก็ได้
    expect(await write(page, opId, 1)).toEqual(['ok', 'ok', 'ok']);
    expect(await write(other, otherId, 2)).toEqual(['tab_replaced', 'tab_replaced', 'ok']);
    await other.getByRole('button', { name: 'ใช้แท็บนี้แทน' }).click();
    await other.getByText('แท็บนี้ออกเลขบิลได้').waitFor();
    await page.getByText('แอปเปิดอยู่ในอีกแท็บ').waitFor();
    expect(await write(page, opId, 3)).toEqual(['tab_replaced', 'tab_replaced', 'ok']);
    expect(await write(other, otherId, 4)).toEqual(['ok', 'ok', 'ok']);
    const cart = await page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      return database && storageTest.readCart(database);
    });
    expect(cart).toMatchObject({ lines: [{ qtyMilli: 4000 }] });
    await expectBills(2);
  });
});

describe('พักบิล', () => {
  /** รหัสสินค้าของบิลที่ทำอยู่และบิลที่พัก */
  const where = () =>
    page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      if (!database) return null;
      const cart = await storageTest.readCart(database);
      const held = await storageTest.readHeldBills(database);
      const operations = await storageTest.readPending(database, 100);
      database.close();
      return {
        cart: cart.lines.map(({ name }) => name),
        held: held.map(({ lines }) => lines[0]?.name),
        audits: operations.map(({ type, entityId, payload }) => ({ type, entityId, payload })),
      };
    });

  it('พัก เรียก สลับ และลบได้ครบทุกช่อง สั่งซ้ำได้ผลเดิม', async () => {
    const result = await page.evaluate(async () => {
      const { openCurrentDevice, discardHeldBill, holdBill, readCart, readHeldBills, recallBill } =
        storageTest;
      const database = await openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      const cart = {
        lines: [
          {
            ...storageTest.testCartLine(1),
            modifiers: [{ id: 'm', name: 'ใหญ่', priceSatang: 1000 }],
            modifiersSatang: 1000,
            discount: { type: 'percent' as const, bp: 500 },
          },
        ],
        channel: 'dine_in' as const,
        discount: { type: 'amount' as const, satang: 300 },
        approval: {
          grossSatang: 2000,
          discountSatang: 400,
          approvedBy: 'owner',
          approvedAt: '2026-12-25T03:00:00.000Z',
        },
      };
      const second = { ...cart, lines: [storageTest.testCartLine(2)] };
      const first = { ...cart, id: 'one', heldAt: '2026-12-25T03:00:00.000Z' };
      await storageTest.saveCart(database, cart);
      await holdBill(database, first);
      const afterHold = [await readCart(database), await readHeldBills(database)];
      await storageTest.saveCart(database, second);
      // สั่งพักใบเดิมซ้ำต้องไม่ล้างบิลใหม่
      const heldAgain = await holdBill(database, first);
      const current = { ...second, id: 'two', heldAt: '2026-12-25T04:00:00.000Z' };
      const recalled = await recallBill(database, 'one', current);
      const recalledAgain = await recallBill(database, 'one', current);
      const afterSwap = [await readCart(database), await readHeldBills(database)];
      const request = {
        opId: 'op',
        type: 'audit.append',
        entityId: 'two',
        occurredAt: '2026-12-25T05:00:00.000Z',
        payload: {
          action: 'held_bill.discard' as const,
          staffId: 'staff',
          itemCount: 2,
          totalSatang: 1700,
        },
      };
      await discardHeldBill(database, request);
      await discardHeldBill(database, request);
      const missing = await discardHeldBill(database, { ...request, opId: 'other' }).catch(
        (error) => error.code,
      );
      return {
        cart,
        first,
        second,
        current,
        afterHold,
        heldAgain,
        recalled,
        recalledAgain,
        afterSwap,
        missing,
        held: await readHeldBills(database),
        payload: request.payload,
      };
    });
    const { cart, first, second, current } = result;
    expect(result.afterHold).toEqual([EMPTY_CART, [first]]);
    expect(result.heldAgain).toEqual(second);
    expect(result.recalled).toEqual(cart);
    expect(result.recalledAgain).toEqual(cart);
    expect(result.afterSwap).toEqual([cart, [current]]);
    expect(result.held).toEqual([]);
    expect(result.missing).toBe('operation_conflict');
    expect((await where())?.audits).toEqual([
      { type: 'audit.append', entityId: 'two', payload: result.payload },
    ]);
  });

  it('ไม่รับใบที่ 51 แต่ยังสลับบิลได้', async () => {
    const result = await page.evaluate(async () => {
      const { holdBill, recallBill, readHeldBills, testCartLine } = storageTest;
      const database = await storageTest.openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      const bill = (n: number) => ({
        ...storageTest.EMPTY_CART,
        lines: [testCartLine(n)],
        id: String(n),
        heldAt: '2026-12-25T03:00:00.000Z',
      });
      for (let n = 1; n <= 50; n += 1) await holdBill(database, bill(n));
      const code = await holdBill(database, bill(51)).catch((error) => error.code);
      const recalled = await recallBill(database, '1', bill(51));
      const held = await readHeldBills(database);
      return { code, recalled: recalled.lines[0]?.name, count: held.length, last: held.at(-1)?.id };
    });
    expect(result).toEqual({
      code: 'too_many_held_bills',
      recalled: 'สินค้าทดสอบ 1',
      count: 50,
      last: '51',
    });
  });

  it.each(['hold', 'recall', 'swap', 'discard'] as const)(
    'บันทึกล้มทุกขั้นของ %s ไม่มีส่วนใดเปลี่ยน',
    async (action) => {
      const results = await page.evaluate(async (name) => {
        const { holdBill, readCart, readHeldBills, readPending, saveCart, testCartLine } =
          storageTest;
        const database = await storageTest.openCurrentDevice();
        if (!database) throw new Error('ยังไม่ได้จับคู่');
        const cart = { ...storageTest.EMPTY_CART, lines: [testCartLine(1)] };
        const bill = (id: string, n: number) => ({
          ...cart,
          lines: [testCartLine(n)],
          id,
          heldAt: '2026-12-25T03:00:00.000Z',
        });
        await holdBill(database, bill('held', 2));
        if (name !== 'recall') await saveCart(database, cart);
        const work = {
          hold: () => holdBill(database, bill('current', 1)),
          recall: () => storageTest.recallBill(database, 'held', null),
          swap: () => storageTest.recallBill(database, 'held', bill('current', 1)),
          discard: () =>
            storageTest.discardHeldBill(database, {
              opId: 'op',
              type: 'audit.append',
              entityId: 'held',
              occurredAt: '2026-12-25T05:00:00.000Z',
              payload: { totalSatang: 2000 },
            }),
        }[name];
        const snapshot = async () =>
          JSON.stringify([
            await readCart(database),
            await readHeldBills(database),
            await readPending(database, 10),
          ]);
        const before = await snapshot();
        const { put, add } = IDBObjectStore.prototype;
        const outcomes: { code: string; isSame: boolean }[] = [];
        for (let step = 1; ; step += 1) {
          let writes = 0;
          const failing = (original: typeof put) =>
            function (this: IDBObjectStore, ...input: Parameters<typeof put>) {
              writes += 1;
              if (writes === step) throw new DOMException('', 'QuotaExceededError');
              return original.apply(this, input);
            };
          IDBObjectStore.prototype.put = failing(put);
          IDBObjectStore.prototype.add = failing(add);
          const code = await work().then(
            () => 'ok',
            (error) => error.code,
          );
          Object.assign(IDBObjectStore.prototype, { put, add });
          if (code === 'ok') break;
          outcomes.push({ code, isSame: (await snapshot()) === before });
        }
        // ล้มตอนจบ transaction ก็ต้องไม่เหลือครึ่งเดียว ตรวจกับสถานะหลังทำสำเร็จแล้วด้วยการสั่งซ้ำ
        const after = await snapshot();
        await work();
        return { outcomes, isStable: (await snapshot()) === after, hasChanged: after !== before };
      }, action);
      expect(results.outcomes.length).toBeGreaterThanOrEqual(3);
      expect(results.outcomes).toEqual(
        results.outcomes.map(() => ({ code: 'storage_full', isSame: true })),
      );
      expect(results).toMatchObject({ isStable: true, hasChanged: true });
    },
  );

  it('ล้มตอนจบ transaction ไม่มีส่วนใดเปลี่ยน', async () => {
    const result = await page.evaluate(async () => {
      const { holdBill, readCart, readHeldBills, saveCart, testCartLine } = storageTest;
      const database = await storageTest.openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      const cart = { ...storageTest.EMPTY_CART, lines: [testCartLine(1)] };
      await saveCart(database, cart);
      const { put } = IDBObjectStore.prototype;
      IDBObjectStore.prototype.put = function (...input) {
        const request = put.apply(this, input);
        // การเขียนสุดท้ายสำเร็จแล้ว แต่ transaction ถูกยกเลิกก่อนลงดิสก์
        if ((input[0] as { key: string }).key === 'cartDiscount') {
          request.addEventListener('success', () => this.transaction.abort());
        }
        return request;
      };
      const bill = { ...cart, id: 'one', heldAt: '2026-12-25T03:00:00.000Z' };
      const code = await holdBill(database, bill).catch((error) => error.code);
      IDBObjectStore.prototype.put = put;
      return { code, cart: await readCart(database), held: await readHeldBills(database) };
    });
    expect(result).toMatchObject({
      code: 'storage_failed',
      cart: { lines: [{ name: 'สินค้าทดสอบ 1' }] },
      held: [],
    });
  });

  it.each(['พัก', 'เรียกกลับ', 'สลับ'])(
    'บังคับปิดเบราว์เซอร์ระหว่าง%s 20 ครั้ง ทุกบิลอยู่ที่เดียว',
    async (action) => {
      await page.evaluate(async () => {
        const database = await storageTest.openCurrentDevice();
        if (!database) return;
        const cart = { ...storageTest.EMPTY_CART, lines: [storageTest.testCartLine(1)] };
        await storageTest.saveCart(database, cart);
        const heldAt = '2026-12-25T03:00:00.000Z';
        const lines = [storageTest.testCartLine(2)];
        // พักใบที่สองโดยไม่ผ่านบิลที่ทำอยู่
        await database.writeState('heldBills', [{ ...cart, lines, id: 'two', heldAt }]);
      });
      const states = new Set<string>();
      for (let round = 0; round < 20; round += 1) {
        const pid = await browserProcess();
        await page.exposeFunction('killBrowser', () => process.kill(pid, 'SIGKILL'));
        const closed = context.waitForEvent('close');
        await page
          .evaluate(
            async ([name, delay]) => {
              const database = await storageTest.openCurrentDevice();
              if (!database) return;
              const { holdBill, readCart, readHeldBills, recallBill, saveCart } = storageTest;
              const { killBrowser } = globalThis as unknown as { killBrowser(): void };
              const newBill = (cart: Awaited<ReturnType<typeof readCart>>) => ({
                ...cart,
                id: crypto.randomUUID(),
                heldAt: new Date().toISOString(),
              });
              let cart = await readCart(database);
              const [oldest] = await readHeldBills(database);
              // จัดให้อยู่ในสภาพก่อนทำ แล้วสั่งปิดคนละจังหวะของการบันทึกในแต่ละรอบ
              if (name === 'เรียกกลับ' && cart.lines.length > 0) {
                cart = await holdBill(database, newBill(cart));
              }
              if (name !== 'เรียกกลับ' && cart.lines.length === 0 && oldest) {
                cart = await recallBill(database, oldest.id, null);
              }
              await saveCart(database, cart);
              const [first] = await readHeldBills(database);
              setTimeout(killBrowser, delay);
              if (name === 'พัก') await holdBill(database, newBill(cart));
              else if (first) {
                await recallBill(database, first.id, name === 'สลับ' ? newBill(cart) : null);
              }
              await new Promise(() => {});
            },
            [action, round % 10] as const,
          )
          .catch(() => {});
        await closed;
        await openBrowser();
        const now = await where();
        expect([...(now?.cart ?? []), ...(now?.held ?? [])].sort()).toEqual([
          'สินค้าทดสอบ 1',
          'สินค้าทดสอบ 2',
        ]);
        states.add(JSON.stringify(now?.cart));
      }
      // ปิดคนละจังหวะจนเห็นทั้งก่อนและหลังบันทึก
      expect(states.size).toBeGreaterThan(1);
    },
    120_000,
  );

  it('แท็บที่ถูกแย่งสิทธิ์พัก เรียก หรือลบบิลไม่ได้', async () => {
    await page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      if (!database) return;
      const cart = { ...storageTest.EMPTY_CART, lines: [storageTest.testCartLine(1)] };
      const heldAt = '2026-12-25T03:00:00.000Z';
      await storageTest.holdBill(database, { ...cart, id: 'one', heldAt });
      await storageTest.saveCart(database, { ...cart, lines: [storageTest.testCartLine(2)] });
    });
    const before = await where();
    const other = await openPage();
    await other.getByRole('button', { name: 'ใช้แท็บนี้แทน' }).click();
    await other.getByText('แท็บนี้ออกเลขบิลได้').waitFor();
    const codes = await page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      if (!database) return null;
      const heldAt = '2026-12-25T03:00:00.000Z';
      const attempts: Promise<unknown>[] = [
        storageTest.holdBill(database, { ...storageTest.EMPTY_CART, id: 'two', heldAt }),
        storageTest.recallBill(database, 'one', null),
        storageTest.discardHeldBill(database, {
          opId: 'op',
          type: 'audit.append',
          entityId: 'one',
          occurredAt: heldAt,
          payload: {},
        }),
      ];
      return Promise.all(
        attempts.map((attempt) =>
          attempt.then(
            () => 'ok',
            (error) => error.code,
          ),
        ),
      );
    });
    expect(codes).toEqual(['tab_replaced', 'tab_replaced', 'tab_replaced']);
    expect(await where()).toEqual(before);
  });

  it('บิลที่รับเงินบางส่วนแล้วพักและสลับไม่ได้ ลบยอดที่รับแล้วจึงได้', async () => {
    const result = await page.evaluate(async () => {
      const { EMPTY_CART, holdBill, readPayments, recallBill, savePayments, testCartLine } =
        storageTest;
      const database = await storageTest.openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      const heldAt = '2026-12-25T03:00:00.000Z';
      const other = { ...EMPTY_CART, lines: [testCartLine(1)] };
      const paid = { ...EMPTY_CART, lines: [testCartLine(2)] };
      const current = { ...paid, id: 'paid', heldAt };
      await holdBill(database, { ...other, id: 'other', heldAt });
      const payment = { method: 'cash' as const, amountSatang: 100, tenderedSatang: 100 };
      await savePayments(database, paid, [{ ...payment, paidAt: heldAt }]);
      const codeOf = (work: Promise<unknown>) =>
        work.then(
          () => 'ok',
          (error) => error.code,
        );
      const codes = [
        await codeOf(holdBill(database, current)),
        await codeOf(recallBill(database, 'other', current)),
        await codeOf(recallBill(database, 'other', null)),
      ];
      const kept = [
        await storageTest.readCart(database),
        (await storageTest.readHeldBills(database)).map(({ id }) => id),
        (await readPayments(database)).length,
      ];
      await savePayments(database, paid, []);
      codes.push(await codeOf(recallBill(database, 'other', current)));
      return { codes, kept, paid };
    });
    const refused = 'cart_has_payments';
    expect(result.codes).toEqual([refused, refused, refused, 'ok']);
    expect(result.kept).toEqual([result.paid, ['other'], 1]);
    expect(await where()).toMatchObject({ cart: ['สินค้าทดสอบ 1'], held: ['สินค้าทดสอบ 2'] });
  });

  it('ยอดที่รับซึ่งแอปรุ่นก่อนทิ้งไว้ ไม่ติดไปกับบิลที่เรียกกลับ', async () => {
    const payments = await page.evaluate(async () => {
      const { EMPTY_CART, holdBill, readPayments, recallBill, savePayments, testCartLine } =
        storageTest;
      const database = await storageTest.openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      const heldAt = '2026-12-25T03:00:00.000Z';
      const lines = [testCartLine(1)];
      await holdBill(database, { ...EMPTY_CART, lines, id: 'one', heldAt });
      const payment = { method: 'cash' as const, amountSatang: 100, tenderedSatang: 100 };
      await savePayments(database, EMPTY_CART, [{ ...payment, paidAt: heldAt }]);
      await recallBill(database, 'one', null);
      return readPayments(database);
    });
    expect(payments).toEqual([]);
  });
});

describe('ปิดบิล', () => {
  /** สิ่งที่การปิดบิลเปลี่ยนได้ทั้งหมด */
  const snapshot = () =>
    page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      const rows = await database.state.toArray();
      const operations = await database.operations.toArray();
      return {
        state: Object.fromEntries(rows.map(({ key, value }) => [key, value])),
        operations: operations.map(({ opId, document }) => [opId, document?.docNo]),
      };
    });

  beforeEach(async () => {
    await page.evaluate(async () => {
      const { applyPull, catalogPages, openCurrentDevice, testRegister, testId } = storageTest;
      const database = await openCurrentDevice();
      const [first] = catalogPages(1, 1);
      if (!database || !first) throw new Error('ยังไม่ได้จับคู่');
      await applyPull(database, {
        ...first,
        shops: first.shops.map((shop) => ({ ...shop, modules: { queue: true } })),
        registers: [testRegister('01')],
      });
      await database.writeState('shift', {
        id: testId(13, 1),
        openedBy: testId(12, 1),
        openedAt: '2026-12-24T01:00:00Z',
        openingFloatSatang: 0,
      });
    });
  });

  /** เก็บบิล 20 บาทที่รับแล้ว 5 บาท คืนคำขอปิดบิลที่รับส่วนที่เหลือ */
  const prepare = (round: number) =>
    page.evaluate(async (n) => {
      const { openCurrentDevice, savePayments, testCartLine, testId } = storageTest;
      const database = await openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      const paidAt = '2026-12-25T03:00:00.000Z';
      const line = { ...testCartLine(1), qtyMilli: 2000, trackStock: true };
      const cart = { lines: [line], channel: 'takeaway', discount: null, approval: null } as const;
      const first = {
        method: 'transfer',
        amountSatang: 500,
        tenderedSatang: null,
        paidAt,
      } as const;
      await savePayments(database, cart, [first]);
      return {
        opId: testId(14, n),
        orderId: testId(15, n),
        documentId: testId(16, n),
        soldAt: paidAt,
        staffId: testId(12, 1),
        cart,
        payments: [
          first,
          { method: 'cash', amountSatang: 1500, tenderedSatang: 2000, paidAt } as const,
        ],
        totalSatang: 2000,
        discountApprovedBy: null,
      };
    }, round);

  it('บังคับปิดเบราว์เซอร์ระหว่างปิดบิล 20 ครั้ง ได้บิลที่ปิดแล้วหรือบิลเดิมอย่างใดอย่างหนึ่ง', async () => {
    let bills = 0;
    let request = await prepare(1);
    for (let round = 1; round <= 20; round += 1) {
      const pid = await browserProcess();
      const closed = context.waitForEvent('close');
      // ปิดคนละจังหวะ ตั้งแต่ยังไม่เริ่มเขียนจนบันทึกเสร็จแล้ว
      const closing = page
        .evaluate(async (checkout) => {
          const database = await storageTest.openCurrentDevice();
          if (database) await storageTest.closeBill(database, checkout);
        }, request)
        .catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, (round - 1) * 2));
      process.kill(pid, 'SIGKILL');
      await Promise.all([closed, closing]);
      await openBrowser();

      const { state, operations } = await snapshot();
      const isClosed = operations.some(([opId]) => opId === request.opId);
      if (isClosed) bills += 1;
      expect(operations.map(([, docNo]) => docNo)).toEqual(upTo(bills));
      expect(state.cart).toHaveLength(isClosed ? 0 : 1);
      expect(state.cartPayments).toHaveLength(isClosed ? 0 : 1);
      expect(state.queue ?? []).toMatchObject(bills > 0 ? [{ last: bills }] : []);
      if (isClosed) request = await prepare(round + 1);
    }
  }, 120_000);

  it('บันทึกล้มที่ขั้นใดก็ตาม หรือล้มตอนจบ ไม่มีส่วนใดเปลี่ยน แล้วสั่งซ้ำได้บิลเดียว', async () => {
    const request = await prepare(1);
    const before = await snapshot();
    /** ล้มที่การเขียนครั้งที่ `step` หรือยกเลิก transaction หลังเขียนครั้งนั้น คืนจำนวนที่เขียนไป */
    const closeWithFault = (step: number, isAbort: boolean) =>
      page.evaluate(
        async ([checkout, failAt, abort]) => {
          const database = await storageTest.openCurrentDevice();
          if (!database) throw new Error('ยังไม่ได้จับคู่');
          const store = IDBObjectStore.prototype;
          const { put, add } = store;
          let writes = 0;
          const wrap = (original: typeof put) =>
            function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
              writes += 1;
              if (writes === failAt && !abort) throw new DOMException('', 'QuotaExceededError');
              const result = original.apply(this, args);
              if (writes === failAt) {
                result.addEventListener('success', () => this.transaction.abort());
              }
              return result;
            };
          store.put = wrap(put);
          store.add = wrap(add);
          const code = await storageTest.closeBill(database, checkout).then(
            () => 'closed',
            (error) => error.code,
          );
          Object.assign(store, { put, add });
          return { code, writes };
        },
        [request, step, isAbort] as const,
      );

    // เลขคิว เลขบิล ลำดับงาน งาน และล้างบิล 4 แถว
    const steps = 8;
    for (const step of upTo(steps)) {
      for (const isAbort of [false, true]) {
        const { code } = await closeWithFault(step, isAbort);
        expect(code).toBe(isAbort ? 'storage_failed' : 'storage_full');
        expect(await snapshot()).toEqual(before);
      }
    }
    expect(await closeWithFault(0, false)).toEqual({ code: 'closed', writes: steps });
    expect(await closeWithFault(0, false)).toEqual({ code: 'closed', writes: 0 });
    const { state, operations } = await snapshot();
    expect(operations).toEqual([[request.opId, 1]]);
    expect(state).toMatchObject({ cart: [], cartPayments: [], queue: [{ last: 1 }] });
  });

  const act = async (action: TableAction, round: number) =>
    page.evaluate(
      async ([name, n]) => {
        const database = await storageTest.openCurrentDevice();
        if (!database) throw new Error('ยังไม่ได้จับคู่');
        const run = await storageTest.prepareTableAction(database, name, n);
        const before = await storageTest.describeTables(database);
        await run();
        await run();
        return { before, after: await storageTest.describeTables(database) };
      },
      [action, round] as const,
    );
  /** ของที่ลูกค้าสั่งทุกชิ้นต้องอยู่ที่เดียว ตัวเลขท้ายชื่อคือจำนวน */
  const first = { table: '1', draft: [] as string[], items: ['สินค้าทดสอบ 1 1', 'สินค้าทดสอบ 2 2'] };
  const second = { table: '2', draft: ['สินค้าทดสอบ 3 3'], items: [] as string[] };
  const orders = ['ticket.order', 'ticket.order'];
  const idle = { cart: [], at: null, held: [['สินค้าทดสอบ 9 9']], sent: orders };
  const lessOne = { ...first, items: ['สินค้าทดสอบ 1 1', 'สินค้าทดสอบ 2 1'] };
  const sentSecond = { ...second, draft: [], items: second.draft };
  const tableResults = {
    send: { ...idle, sent: [...orders, 'ticket.order'], tickets: [first, sentSecond] },
    switch: { ...idle, at: '1 order', tickets: [first, second] },
    cancelItem: { ...idle, sent: [...orders, 'ticket.cancel'], tickets: [lessOne, second] },
    cancelTicket: { ...idle, sent: [...orders, 'ticket.cancel'], tickets: [second] },
    close: { ...idle, sent: [...orders, 'order.create'], tickets: [second] },
    // รอบที่ยังไม่ส่งกับรอบที่ยังไม่สั่งยังอยู่ และโต๊ะ 3 ที่จ่ายที่เครื่องอื่นแล้วหายไป
    receive: {
      ...{ ...idle, sent: [...orders, 'ticket.order'] },
      tickets: [
        { ...first, items: ['สินค้าทดสอบ 1 0', 'สินค้าทดสอบ 2 2', 'สินค้าทดสอบ 4 4'] },
        { ...second, items: ['สินค้าทดสอบ 5 5'] },
      ],
    },
    move: {
      ...{ ...idle, sent: [...orders, 'ticket.move'] },
      tickets: [{ ...first, table: '2', draft: second.draft }],
    },
    merge: {
      ...{ ...idle, sent: [...orders, 'ticket.order', 'ticket.move'] },
      tickets: [
        second,
        { table: '3', draft: [], items: ['สินค้าทดสอบ 1 1', 'สินค้าทดสอบ 4 4', 'สินค้าทดสอบ 2 2'] },
      ],
    },
    // จ่ายสินค้า 2 ไปหนึ่งจากสองชิ้น
    split: { ...idle, sent: [...orders, 'order.create'], tickets: [lessOne, second] },
  } satisfies Record<TableAction, object>;
  const tableActions: [string, TableAction][] = [
    ['สั่ง', 'send'],
    ['เปลี่ยนโต๊ะ', 'switch'],
    ['ยกเลิกรายการ', 'cancelItem'],
    ['ยกเลิกทั้งโต๊ะ', 'cancelTicket'],
    ['ปิดบิล', 'close'],
    ['รับข้อมูลจากเครื่องอื่น', 'receive'],
    ['ย้ายโต๊ะ', 'move'],
    ['รวมโต๊ะ', 'merge'],
    ['ปิดบิลที่แยก', 'split'],
  ];

  it.each(tableActions)('โต๊ะ: %s ครั้งเดียวแม้สั่งซ้ำ', async (_name, action) => {
    const { after } = await act(action, 1);
    expect(after).toEqual(tableResults[action]);
  });

  it.each(tableActions)(
    'โต๊ะ: บังคับปิดเบราว์เซอร์ระหว่าง%s 20 ครั้ง ทุกรายการอยู่ที่เดียว',
    async (_name, action) => {
      const { before, after } = await act(action, 1);
      const seen = new Set<string>();
      for (let round = 2; round <= 21; round += 1) {
        const pid = await browserProcess();
        await page.exposeFunction('killBrowser', () => process.kill(pid, 'SIGKILL'));
        const closed = context.waitForEvent('close');
        await page
          .evaluate(
            async ([name, n, delay]) => {
              const database = await storageTest.openCurrentDevice();
              if (!database) return;
              const run = await storageTest.prepareTableAction(database, name, n);
              const { killBrowser } = globalThis as unknown as { killBrowser(): void };
              setTimeout(killBrowser, delay);
              await run();
              await new Promise(() => {});
            },
            [action, round, (round - 2) * 2] as const,
          )
          .catch(() => {});
        await closed;
        await openBrowser();
        const now = await page.evaluate(async () => {
          const database = await storageTest.openCurrentDevice();
          return database && storageTest.describeTables(database);
        });
        expect([before, after]).toContainEqual(now);
        seen.add(JSON.stringify(now));
      }
      // ปิดคนละจังหวะจนเห็นทั้งก่อนและหลังบันทึก
      expect(seen.size).toBe(2);
    },
    120_000,
  );

  it.each(tableActions)(
    'โต๊ะ: %s แล้วบันทึกล้มที่ขั้นใดก็ตาม ไม่มีส่วนใดเปลี่ยน แล้วสั่งซ้ำได้',
    async (_name, action) => {
      const { before, codes, after } = await page.evaluate(async (name) => {
        const database = await storageTest.openCurrentDevice();
        if (!database) throw new Error('ยังไม่ได้จับคู่');
        const { describeTables, prepareTableAction } = storageTest;
        const run = await prepareTableAction(database, name, 1);
        const before = JSON.stringify(await describeTables(database));
        const store = IDBObjectStore.prototype;
        const { put, add, delete: remove } = store;
        const codes: string[] = [];
        for (let failAt = 1; ; failAt += 1) {
          let writes = 0;
          const wrap = <A extends unknown[]>(original: (...args: A) => IDBRequest) =>
            function (this: IDBObjectStore, ...args: A) {
              writes += 1;
              if (writes === failAt) throw new DOMException('', 'QuotaExceededError');
              return original.apply(this, args);
            };
          Object.assign(store, { put: wrap(put), add: wrap(add), delete: wrap(remove) });
          const code = await run().then(
            () => 'done',
            (error) => error.code as string,
          );
          Object.assign(store, { put, add, delete: remove });
          codes.push(code);
          if (code === 'done') break;
          const now = JSON.stringify(await describeTables(database));
          if (now !== before) throw new Error(`ขั้นที่ ${failAt} เหลือข้อมูลครึ่งเดียว ${now}`);
        }
        return { before, codes, after: await describeTables(database) };
      }, action);
      expect(before).toContain('สินค้าทดสอบ 3 3');
      expect(codes.length).toBeGreaterThan(3);
      expect(new Set(codes)).toEqual(new Set(['storage_full', 'done']));
      expect(after).toEqual(tableResults[action]);
    },
  );

  it('รอบที่ถูกกักยังเก็บเงินได้แม้เซิร์ฟเวอร์บอกว่าโต๊ะจ่ายครบแล้ว', async () => {
    const tables = await page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      const receive = await storageTest.prepareTableAction(database, 'receive', 1);
      const [paid] = (await database.ticketItems.toArray()).filter(({ line }) =>
        line.name.endsWith(' 6'),
      );
      if (!paid) throw new Error('ไม่มีโต๊ะ 3');
      const result = { status: 'quarantined', errorCode: 'staff_not_allowed' } as const;
      await database.operations.where({ opId: paid.roundId }).modify({ result });
      await receive();
      return (await storageTest.describeTables(database)).tickets;
    });
    expect(tables.at(-1)).toEqual({ table: '3', draft: [], items: ['สินค้าทดสอบ 6 6'] });
  });

  it('โต๊ะที่ปิดบิลแล้วคิดเงินหรือสั่งเพิ่มด้วยบิลเดิมไม่ได้', async () => {
    const codes = await page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      if (!database) return null;
      const { openTable, prepareTableAction, readCartTable, sendRound, EMPTY_CART } = storageTest;
      const close = await prepareTableAction(database, 'close', 1);
      const table = await readCartTable(database);
      const items = (await database.ticketItems.toArray()).map((item) => ({
        ...item,
        id: crypto.randomUUID(),
      }));
      if (!table) return null;
      await close();
      const hold = { id: 'hold', heldAt: table.openedAt };
      const attempts = [
        openTable(database, { table, current: EMPTY_CART, hold }),
        sendRound(database, { table: { ...table, mode: 'order' }, items }),
      ];
      return Promise.all(
        attempts.map((attempt) =>
          attempt.then(
            () => 'done',
            (error) => error.code,
          ),
        ),
      );
    });
    expect(codes).toEqual(['ticket_changed', 'ticket_changed']);
  });

  it('ปิดกะไม่ได้ขณะมีโต๊ะเปิดอยู่ แม้ไม่มีบิลอื่นค้าง', async () => {
    const code = await page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      if (!database) return null;
      await storageTest.fillTables(database, 1, 1);
      const shiftId = storageTest.testId(13, 1);
      return storageTest.confirmCount(database, { id: 'count', shiftId, countedSatang: 0 }).then(
        () => 'done',
        (error) => error.code,
      );
    });
    expect(code).toBe('bills_left');
  });

  it('สองแท็บสั่งปิดบิลเดียวกันพร้อมกัน ได้บิลเดียว', async () => {
    const request = await prepare(1);
    const other = await openPage();
    const close = (target: Page) =>
      target.evaluate(async (checkout) => {
        const database = await storageTest.openCurrentDevice();
        if (!database) throw new Error('ยังไม่ได้จับคู่');
        return storageTest.closeBill(database, checkout).then(
          ({ documentNo }) => documentNo,
          (error) => error.code as string,
        );
      }, request);
    const results = await Promise.all([close(page), close(other), close(page)]);
    expect(results.filter((result) => result !== 'tab_replaced')).not.toHaveLength(0);
    expect(new Set(results.filter((result) => result !== 'tab_replaced'))).toEqual(
      new Set(['R01A-000001']),
    );
    expect((await snapshot()).operations).toEqual([[request.opId, 1]]);
  });
});

describe('ปิดกะ', () => {
  const request = {
    opId: '00000000-0000-4000-8000-0000000000c1',
    closedBy: '00000000-0000-4000-8000-000000000012',
    closedAt: '2026-12-25T11:00:00.000Z',
    countedSatang: 50_000,
    expectedSatang: 51_000,
    reason: 'wrong_change' as const,
  };
  type Request = typeof request & { shiftId: string };

  /** เปิดกะ 500 บาท ขายเงินสด 10 บาท แล้วยืนยันยอดที่นับ */
  const prepare = (opId = request.opId): Promise<Request> =>
    page.evaluate(
      async ([base, id]) => {
        const s = storageTest;
        const database = await s.openCurrentDevice();
        if (!database) throw new Error('ยังไม่ได้จับคู่');
        if (!(await s.readPullProgress(database)).complete) {
          const [first] = s.catalogPages(1, 1);
          if (first) await s.applyPull(database, { ...first, registers: [s.testRegister('01')] });
        }
        const at = '2026-12-25T03:00:00.000Z';
        const { closedBy } = base;
        const opening = { openedBy: closedBy, openedAt: at, openingFloatSatang: 50_000 };
        const shift = (await s.readShift(database)) ?? (await s.openShift(database, opening));
        if ((await database.operations.toCollection().last())?.type === 'shift.open') {
          await s.closeBill(database, {
            opId: crypto.randomUUID(),
            orderId: crypto.randomUUID(),
            documentId: crypto.randomUUID(),
            soldAt: at,
            staffId: closedBy,
            cart: { ...s.EMPTY_CART, lines: [s.testCartLine(1)] },
            payments: [{ method: 'cash', amountSatang: 1000, tenderedSatang: 2000, paidAt: at }],
            totalSatang: 1000,
            discountApprovedBy: null,
          });
        }
        const count = { id: crypto.randomUUID(), shiftId: shift.id, countedSatang: 50_000 };
        await s.confirmCount(database, count);
        return { ...base, opId: id, shiftId: shift.id };
      },
      [request, opId] as const,
    );
  const snapshot = () =>
    page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      const rows = await database.state.toArray();
      const operations = await database.operations.toArray();
      return {
        state: Object.fromEntries(rows.map(({ key, value }) => [key, value])),
        closings: operations.filter(({ type }) => type === 'shift.close'),
      };
    });
  const close = (target: Page, closing: Request) =>
    target.evaluate(async (item) => {
      const database = await storageTest.openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      return storageTest.closeShift(database, item).then(
        () => 'closed',
        (error) => error.code as string,
      );
    }, closing);

  it('บังคับปิดเบราว์เซอร์ระหว่างปิดกะ 20 ครั้ง กะยังเปิดครบหรือปิดพร้อมงานเดียว', async () => {
    let closedCount = 0;
    for (let round = 1; round <= 20; round += 1) {
      const closing = await prepare(`00000000-0000-4000-8000-${String(round).padStart(12, '0')}`);
      const pid = await browserProcess();
      const gone = context.waitForEvent('close');
      const working = close(page, closing).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, (round - 1) * 2));
      process.kill(pid, 'SIGKILL');
      await Promise.all([gone, working]);
      await openBrowser();

      const { state, closings } = await snapshot();
      const isClosed = closings.length > closedCount;
      if (isClosed) closedCount += 1;
      expect(closings).toHaveLength(closedCount);
      if (isClosed) {
        expect(closings.at(-1)).toMatchObject({ opId: closing.opId, entityId: closing.shiftId });
        expect([state.shift, state.shiftCount]).toEqual([undefined, undefined]);
      } else {
        expect(state).toMatchObject({
          shift: { id: closing.shiftId },
          shiftCount: { shiftId: closing.shiftId, firstCountedSatang: 50_000 },
        });
      }
    }
  }, 120_000);

  it('บันทึกล้มที่ขั้นใดก็ตามไม่มีส่วนใดเปลี่ยน แล้วสั่งซ้ำได้การปิดกะเดียว', async () => {
    const closing = await prepare();
    const before = await snapshot();
    const closeWithFault = (failAt: number, isAbort: boolean) =>
      page.evaluate(
        async ([item, step, abort]) => {
          const database = await storageTest.openCurrentDevice();
          if (!database) throw new Error('ยังไม่ได้จับคู่');
          const store = IDBObjectStore.prototype;
          const names = ['put', 'add', 'delete'] as const;
          const originals = names.map((name) => [name, store[name]] as const);
          let writes = 0;
          for (const [name, original] of originals) {
            Object.assign(store, {
              [name](this: IDBObjectStore, ...args: unknown[]) {
                writes += 1;
                if (writes === step && !abort) throw new DOMException('', 'QuotaExceededError');
                const result: IDBRequest = Reflect.apply(original, this, args);
                if (writes === step) {
                  result.addEventListener('success', () => this.transaction.abort());
                }
                return result;
              },
            });
          }
          const code = await storageTest.closeShift(database, item).then(
            () => 'closed',
            (error) => error.code as string,
          );
          for (const [name, original] of originals) Object.assign(store, { [name]: original });
          return { code, writes };
        },
        [closing, failAt, isAbort] as const,
      );

    // ลำดับงาน งาน และลบ 3 แถว
    const steps = 5;
    for (const step of upTo(steps)) {
      for (const isAbort of [false, true]) {
        const { code } = await closeWithFault(step, isAbort);
        expect(code).toBe(isAbort ? 'storage_failed' : 'storage_full');
        expect(await snapshot()).toEqual(before);
      }
    }
    expect(await closeWithFault(0, false)).toEqual({ code: 'closed', writes: steps });
    expect(await closeWithFault(0, false)).toEqual({ code: 'closed', writes: 0 });
    const { state, closings } = await snapshot();
    expect(closings).toHaveLength(1);
    const { opId: _opId, shiftId: _shiftId, ...content } = closing;
    expect(shiftCloseSchema.parse(closings[0]?.payload)).toEqual({
      ...content,
      countTimes: 1,
      firstCountedSatang: 50_000,
      firstExpectedSatang: 51_000,
    });
    expect(state.shift).toBeUndefined();
  });

  it('สองแท็บสั่งปิดพร้อมกันได้การปิดกะเดียว', async () => {
    const closing = await prepare();
    const other = await openPage();
    const results = await Promise.all([
      close(page, closing),
      close(other, { ...closing, opId: '00000000-0000-4000-8000-0000000000c2' }),
      close(page, closing),
    ]);
    expect(results).toContain('closed');
    expect((await snapshot()).closings).toHaveLength(1);
  });

  it('ไม่ปิดเมื่อยังไม่นับ ยอดเปลี่ยน มีบิลค้าง หรือเป็นกะอื่น', async () => {
    const closing = await prepare();
    expect(await close(page, { ...closing, expectedSatang: 1 })).toBe('amount_changed');
    expect(await close(page, { ...closing, shiftId: closing.opId })).toBe('no_shift');
    const write = (change: 'cart' | 'held' | 'count') =>
      page.evaluate(async (what) => {
        const s = storageTest;
        const database = await s.openCurrentDevice();
        if (!database) throw new Error('ยังไม่ได้จับคู่');
        const lines = [s.testCartLine(1)];
        if (what === 'count') return void (await database.state.delete('shiftCount'));
        if (what === 'cart') return s.saveCart(database, { ...s.EMPTY_CART, lines });
        const heldAt = new Date().toISOString();
        return s.holdBill(database, { ...s.EMPTY_CART, lines, id: 'one', heldAt });
      }, change);
    await write('cart');
    expect(await close(page, closing)).toBe('bills_left');
    await write('held');
    expect(await close(page, closing)).toBe('bills_left');
    await page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      await database?.state.delete('heldBills');
    });
    await write('count');
    expect(await close(page, closing)).toBe('amount_changed');
    expect((await snapshot()).closings).toHaveLength(0);
  });

  it('นับใหม่เก็บผลครั้งแรกไว้ และสั่งซ้ำด้วยรหัสเดิมไม่นับเพิ่ม', async () => {
    const { shiftId } = await prepare();
    const counts = await page.evaluate(async (id) => {
      const database = await storageTest.openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      const again = { id: 'again', shiftId: id, countedSatang: 51_000 };
      const first = await storageTest.confirmCount(database, again);
      const repeated = await storageTest.confirmCount(database, again);
      return [first.count, repeated.count];
    }, shiftId);
    for (const count of counts) {
      expect(count).toMatchObject({
        countTimes: 2,
        firstCountedSatang: 50_000,
        firstExpectedSatang: 51_000,
      });
    }
  });

  it('บิลในเครื่องที่อ่านไม่ได้ทำให้หยุด ไม่เดายอด', async () => {
    const closing = await prepare();
    await page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      await database?.operations
        .where('seq')
        .equals(2)
        .modify({ payload: { broken: true } });
    });
    expect(await close(page, closing)).toBe('invalid_data');
    expect((await snapshot()).closings).toHaveLength(0);
  });
});

describe('เงินเข้า-ออก', () => {
  const staffId = '00000000-0000-4000-8000-000000000012';
  const requestFor = (n: number, shiftId: string) => ({
    opId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    movementId: `00000000-0000-4000-8001-${String(n).padStart(12, '0')}`,
    occurredAt: '2026-12-25T05:00:00.000Z',
    shiftId,
    staffId,
    kind: 'pay_out' as const,
    amountSatang: 20_000,
    reason: 'purchase' as const,
    note: null,
  });
  type Request = ReturnType<typeof requestFor>;

  /** เปิดกะ 500 บาท คืนรหัสกะ */
  const prepare = () =>
    page.evaluate(async (openedBy) => {
      const s = storageTest;
      const database = await s.openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      const opening = {
        openedBy,
        openedAt: '2026-12-25T03:00:00.000Z',
        openingFloatSatang: 50_000,
      };
      return ((await s.readShift(database)) ?? (await s.openShift(database, opening))).id;
    }, staffId);
  const record = (target: Page, request: Request) =>
    target.evaluate(async (item) => {
      const database = await storageTest.openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      return storageTest.recordCashMovement(database, item).then(
        () => 'saved',
        (error) => error.code as string,
      );
    }, request);
  const snapshot = () =>
    page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      if (!database) throw new Error('ยังไม่ได้จับคู่');
      const state = await database.state.toArray();
      return { state, operations: await database.operations.toArray() };
    });
  const savedIds = async () =>
    (await snapshot()).operations.flatMap(({ type, opId }) => (type === 'cash.move' ? opId : []));

  it('บันทึกล้มที่ขั้นใดก็ตามไม่มีส่วนใดเปลี่ยน แล้วสั่งซ้ำได้รายการเดียว', async () => {
    const request = requestFor(1, await prepare());
    const before = await snapshot();
    const recordWithFault = (failAt: number, isAbort: boolean) =>
      page.evaluate(
        async ([item, step, abort]) => {
          const database = await storageTest.openCurrentDevice();
          if (!database) throw new Error('ยังไม่ได้จับคู่');
          const store = IDBObjectStore.prototype;
          const { put, add } = store;
          let writes = 0;
          const wrap = (original: typeof put) =>
            function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
              writes += 1;
              if (writes === step && !abort) throw new DOMException('', 'QuotaExceededError');
              const result = original.apply(this, args);
              if (writes === step) {
                result.addEventListener('success', () => this.transaction.abort());
              }
              return result;
            };
          Object.assign(store, { put: wrap(put), add: wrap(add) });
          const code = await storageTest.recordCashMovement(database, item).then(
            () => 'saved',
            (error) => error.code as string,
          );
          Object.assign(store, { put, add });
          return { code, writes };
        },
        [request, failAt, isAbort] as const,
      );
    // ลำดับงาน และงาน
    const steps = 2;
    for (const step of upTo(steps)) {
      for (const isAbort of [false, true]) {
        const { code } = await recordWithFault(step, isAbort);
        expect(code).toBe(isAbort ? 'storage_failed' : 'storage_full');
        expect(await snapshot()).toEqual(before);
      }
    }
    expect(await recordWithFault(0, false)).toEqual({ code: 'saved', writes: steps });
    expect(await recordWithFault(0, false)).toEqual({ code: 'saved', writes: 0 });
    expect(await savedIds()).toEqual([request.opId]);
  });

  it('บังคับปิดเบราว์เซอร์ระหว่างบันทึก 20 ครั้ง รายการที่บอกว่าบันทึกแล้วไม่หาย และสั่งซ้ำได้รายการเดียว', async () => {
    const shiftId = await prepare();
    for (let round = 1; round <= 20; round += 1) {
      const request = requestFor(round, shiftId);
      const pid = await browserProcess();
      const gone = context.waitForEvent('close');
      const working = record(page, request).catch(() => 'killed');
      await new Promise((resolve) => setTimeout(resolve, (round - 1) * 2));
      process.kill(pid, 'SIGKILL');
      const [, result] = await Promise.all([gone, working]);
      await openBrowser();
      if (result === 'saved') expect(await savedIds()).toContain(request.opId);
      expect(await record(page, request)).toBe('saved');
      expect(await savedIds()).toEqual(upTo(round).map((n) => requestFor(n, shiftId).opId));
    }
  }, 120_000);

  it('สองแท็บสั่งรายการเดียวกันพร้อมกันได้รายการเดียว', async () => {
    const request = requestFor(1, await prepare());
    const other = await openPage();
    const results = await Promise.all([
      record(page, request),
      record(other, request),
      record(page, request),
    ]);
    expect(results).toContain('saved');
    expect(await savedIds()).toEqual([request.opId]);
  });

  it('สั่งพร้อมกับปิดกะ ได้ยอดปิดที่รวมรายการ หรือไม่มีรายการ อย่างใดอย่างหนึ่ง', async () => {
    const outcomes = await page.evaluate(
      async ([base, rounds]) => {
        const s = storageTest;
        const database = await s.openCurrentDevice();
        if (!database) throw new Error('ยังไม่ได้จับคู่');
        const results: { first: string; second: string; isOpen: boolean; saved: boolean }[] = [];
        for (let round = 0; round < rounds; round += 1) {
          const at = '2026-12-25T03:00:00.000Z';
          const opening = { openedBy: base.staffId, openedAt: at, openingFloatSatang: 50_000 };
          const { id: shiftId } = await s.openShift(database, opening);
          await s.confirmCount(database, {
            id: crypto.randomUUID(),
            shiftId,
            countedSatang: 50_000,
          });
          const movement = { ...base, shiftId, opId: crypto.randomUUID() };
          const closing = {
            opId: crypto.randomUUID(),
            shiftId,
            closedBy: base.staffId,
            closedAt: at,
            countedSatang: 50_000,
            expectedSatang: 50_000,
            reason: null,
          };
          const record = () => s.recordCashMovement(database, movement);
          const close = () => s.closeShift(database, closing);
          const work = round % 2 ? [record, close] : [close, record];
          const [first = '', second = ''] = await Promise.all(
            work.map((run) =>
              run().then(
                () => 'saved',
                (error) => error.code as string,
              ),
            ),
          );
          const isOpen = (await s.readShift(database)) !== null;
          const saved = await s.hasCashMovement(database, movement.opId);
          results.push({ first, second, isOpen, saved });
          if (isOpen) {
            await s.closeShift(database, {
              ...closing,
              countedSatang: 30_000,
              expectedSatang: 30_000,
            });
          }
        }
        return results;
      },
      [requestFor(1, ''), 10] as const,
    );
    outcomes.forEach((outcome, round) => {
      expect(outcome).toEqual(
        round % 2
          ? { first: 'saved', second: 'amount_changed', isOpen: true, saved: true }
          : { first: 'saved', second: 'no_shift', isOpen: false, saved: false },
      );
    });
  });

  it('ไม่บันทึกลงกะอื่นหรือค่าที่ผิด แต่สั่งซ้ำหลังปิดกะยังได้ผลเดิม', async () => {
    const shiftId = await prepare();
    const request = requestFor(1, shiftId);
    expect(await record(page, { ...request, shiftId: request.opId })).toBe('no_shift');
    expect(await record(page, { ...request, amountSatang: 0 })).toBe('invalid_data');
    expect(await savedIds()).toEqual([]);
    expect(await record(page, request)).toBe('saved');
    await page.evaluate(
      async ([id, closedBy]) => {
        const s = storageTest;
        const database = await s.openCurrentDevice();
        if (!database) throw new Error('ยังไม่ได้จับคู่');
        await s.confirmCount(database, { id: 'count', shiftId: id, countedSatang: 30_000 });
        await s.closeShift(database, {
          opId: crypto.randomUUID(),
          shiftId: id,
          closedBy,
          closedAt: '2026-12-25T11:00:00.000Z',
          countedSatang: 30_000,
          expectedSatang: 30_000,
          reason: null,
        });
      },
      [shiftId, staffId] as const,
    );
    expect(await record(page, request)).toBe('saved');
    expect(await record(page, requestFor(2, shiftId))).toBe('no_shift');
    expect(await savedIds()).toEqual([request.opId]);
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

  it('อัปเดตจากแอปรุ่นก่อน ดึงใหม่ทั้งหมดหนึ่งครั้ง ระหว่างนั้นยังขายได้และงานค้างอยู่ครบ', async () => {
    const steps = await page.evaluate(async () => {
      const { applyPull, catalogPages, openCurrentDevice, readPullProgress } = storageTest;
      const { recordOperations, testSale } = storageTest;
      const database = await openCurrentDevice();
      if (!database) return null;
      const [first, second] = catalogPages(20, 10);
      await applyPull(database, first);
      await applyPull(database, second);
      await recordOperations(database, [testSale(crypto.randomUUID())]);
      // รูปแบบที่แอปรุ่นก่อนเก็บ
      await database.writeState('pull', { cursor: 20, complete: true });
      return [
        await readPullProgress(database),
        await applyPull(database, first),
        await applyPull(database, second),
        await readPullProgress(database),
      ];
    });
    expect(steps).toEqual([
      { cursor: 0, complete: true },
      { cursor: 10, complete: true },
      { cursor: 20, complete: true },
      { cursor: 20, complete: true },
    ]);
    expect(await pendingSeqs()).toEqual([1]);
  });

  it('ไม่รับข้อมูลของร้านอื่นหรือเครื่องอื่น', async () => {
    const codes = await page.evaluate(async () => {
      const { applyPull, emptyPull, openCurrentDevice, testDevice } = storageTest;
      const database = await openCurrentDevice();
      if (!database) return null;
      const code = (overrides: object) =>
        applyPull(database, { ...emptyPull(0, 1), ...overrides }).catch((error) => error.code);
      return [
        await code({ shopId: testDevice(1, 2).shopId }),
        await code({ deviceId: testDevice(2).deviceId }),
      ];
    });
    expect(codes).toEqual(['wrong_shop', 'wrong_device']);
  });

  it('ร้านใหม่ได้แถวร้านที่ rev เป็น 0 และไม่ถือว่าครบถ้าไม่มีข้อมูลร้าน', async () => {
    const result = await page.evaluate(async () => {
      const { applyPull, catalogPages, emptyPull, openCurrentDevice, readShop } = storageTest;
      const database = await openCurrentDevice();
      if (!database) return null;
      const code = await applyPull(database, emptyPull(0, 1)).catch((error) => error.code);
      const [first] = catalogPages(1, 1);
      const progress = await applyPull(database, first);
      return { code, progress, name: (await readShop(database)).shop?.name };
    });
    expect(result).toEqual({
      code: 'invalid_data',
      progress: { cursor: 1, complete: true },
      name: 'ร้านสมมติ',
    });
  });

  it('คำตอบที่มาช้าไม่ทับสิทธิ์ใช้งานที่ใหม่กว่า', async () => {
    const plan = await page.evaluate(async () => {
      const { applyPull, catalogPages, emptyPull, openCurrentDevice, readShop } = storageTest;
      const database = await openCurrentDevice();
      if (!database) return null;
      for (const response of catalogPages(1, 1)) await applyPull(database, response);
      const respond = (name: string, serverTime: string) => {
        const response = emptyPull(1, 1);
        const entitlement = { plan: name, paidUntil: '2027-01-01', graceDays: 7 };
        return { ...response, serverTime, context: { ...response.context, entitlement } };
      };
      await applyPull(database, respond('ใหม่', '2026-12-24T12:00:02Z'));
      await applyPull(database, respond('เก่า', '2026-12-24T19:00:01+07:00'));
      return (await readShop(database)).context?.entitlement?.plan;
    });
    expect(plan).toBe('ใหม่');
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
      const { registerId } = storageTest.testDevice(9, 9);
      const moved = await enrollDevice({ ...storageTest.testDevice(1, 1), registerId }).catch(
        (error) => error.code,
      );
      const again = await enrollDevice(storageTest.testDevice(1, 1));
      await storageTest.recordOperations(again, [storageTest.testSale(crypto.randomUUID())]);
      const kept = [(await readCatalog(again)).products.length, await countPending(again)];
      return {
        fresh,
        isNewShop: shopId === storageTest.testDevice(2, 2).shopId,
        conflict,
        moved,
        kept,
      };
    });
    expect(result).toEqual({
      fresh: [0, 0],
      isNewShop: true,
      conflict: 'enrollment_conflict',
      moved: 'enrollment_conflict',
      kept: [5, 2],
    });
  });

  it('แท็บหนึ่งจับคู่เครื่องใหม่ อีกแท็บบันทึกลงเครื่องเดิมไม่ได้', async () => {
    await page.getByRole('button', { name: 'บันทึก 1 งาน' }).click();
    await summary().getByText('งานรอส่ง 1 งาน').waitFor();
    const other = await openPage();
    await other.evaluate(async () => {
      await storageTest.enrollDevice(storageTest.testDevice(2, 2));
    });

    await page.getByRole('button', { name: 'บันทึก 1 งาน' }).click();
    await page.getByText('ผิดพลาด: device_replaced').waitFor();
    expect(await pendingSeqs()).toEqual([]);
    const kept = await other.evaluate(async () => {
      const old = await storageTest.enrollDevice(storageTest.testDevice(1, 1));
      return storageTest.countPending(old);
    });
    expect(kept).toBe(1);
  });

  it('จับคู่เสร็จและแท็บอื่นเปิดได้ แม้ยังไม่ได้ตอบคำขอเก็บข้อมูลถาวร', async () => {
    const other = await openPage();
    await page.evaluate(async () => {
      navigator.storage.persist = () => new Promise(() => {});
      await storageTest.enrollDevice(storageTest.testDevice(2, 2));
    });
    const opened = await other.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      return database && (await storageTest.readShop(database)).device.deviceId;
    });
    const expected = await page.evaluate(() => storageTest.testDevice(2, 2).deviceId);
    expect(opened).toBe(expected);
  });

  it('แอปปิดกลางการเปลี่ยนเครื่อง เปิดใหม่แล้วเปลี่ยนต่อให้จบ', async () => {
    const result = await page.evaluate(async () => {
      const { enrollDevice, openCurrentDevice, readShop, testDevice } = storageTest;
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === 'current') throw new DOMException('', 'UnknownError');
        return put.apply(this, args);
      };
      const code = await enrollDevice(testDevice(2, 2)).catch((error) => error.code);
      IDBObjectStore.prototype.put = put;
      const database = await openCurrentDevice();
      const device = database && (await readShop(database)).device;
      return { code, isNew: device?.deviceId === testDevice(2, 2).deviceId };
    });
    expect(result).toEqual({ code: 'storage_failed', isNew: true });
  });

  it('ข้อมูลถูกล้างแล้วบอกว่าต้องจับคู่ใหม่ ไม่ให้บันทึกลงฐานเปล่า', async () => {
    const result = await page.evaluate(async () => {
      const { openCurrentDevice, recordOperations, testSale } = storageTest;
      const database = await openCurrentDevice();
      if (!database) return null;
      await database.delete({ disableAutoOpen: false });
      const attempts = [
        recordOperations(database, [testSale(crypto.randomUUID())]),
        storageTest.countPending(database),
        storageTest.readPending(database, 1),
        storageTest.readPullProgress(database),
        storageTest.readCatalog(database),
        storageTest.readStaff(database),
      ];
      const codes = await Promise.all(
        attempts.map((attempt: Promise<unknown>) => attempt.catch((error) => error.code)),
      );
      database.close();
      return { codes: [...new Set(codes)], current: await openCurrentDevice() };
    });
    expect(result).toEqual({ codes: ['not_enrolled'], current: null });
  });

  it('แอปรุ่นถัดไปเพิ่มที่เก็บได้ แท็บเก่าหยุดใช้ และย้อนกลับแล้วบันทึกต่อได้', async () => {
    await page.getByRole('button', { name: 'บันทึก 1 งาน' }).click();
    await summary().getByText('งานรอส่ง 1 งาน').waitFor();
    const next = await context.newPage();
    await next.route('**/blank', (route) => route.fulfill({ body: 'ว่าง' }));
    await next.goto(`http://localhost:${port}/blank`);

    const kept = await next.evaluate(async () => {
      const names = (await indexedDB.databases()).map(({ name }) => name ?? '');
      const request = indexedDB.open(names.find((name) => name !== 'pos-app') ?? '', 60);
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

  it('อัปเดตจากฐานรุ่นแรกแล้วงานอยู่ครบทุกช่อง และบันทึกต่อได้', async () => {
    await page.getByRole('button', { name: 'บันทึก 1 งาน' }).click();
    await summary().getByText('งานรอส่ง 1 งาน').waitFor();
    await page.close();
    page = await context.newPage();
    await page.route('**/blank', (route) => route.fulfill({ body: 'ว่าง' }));
    await page.goto(`http://localhost:${port}/blank`);
    /** สร้างฐานใหม่ด้วยโครงรุ่นแรก แล้วใส่ข้อมูลเดิมกลับ */
    const before = await page.evaluate(async () => {
      const wait = <T>(request: IDBRequest<T>) =>
        new Promise<T>((resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      const names = (await indexedDB.databases()).map((item) => item.name ?? '');
      const name = names.find((item) => item !== 'pos-app') ?? '';
      const current = await wait(indexedDB.open(name));
      const stores = [...current.objectStoreNames];
      const reading = current.transaction(stores);
      const rows = await Promise.all(
        stores.map(async (store) => {
          const { keyPath } = reading.objectStore(store);
          return { store, keyPath, values: await wait(reading.objectStore(store).getAll()) };
        }),
      );
      current.close();
      await wait(indexedDB.deleteDatabase(name));
      const opening = indexedDB.open(name, 10);
      opening.onupgradeneeded = () => {
        for (const { store, keyPath, values } of rows) {
          const created = opening.result.createObjectStore(store, { keyPath });
          if (store === 'operations') {
            created.createIndex('opId', 'opId', { unique: true });
            for (const index of ['entityId', 'pendingSeq']) created.createIndex(index, index);
          }
          for (const value of values) created.put(value);
        }
      };
      (await wait(opening)).close();
      return rows.find(({ store }) => store === 'operations')?.values;
    });
    expect(before).toHaveLength(1);

    page = await openPage();
    await summary().getByText('งานรอส่ง 1 งาน').waitFor();
    const after = await page.evaluate(async () => {
      const database = await storageTest.openCurrentDevice();
      return { version: database?.verno, rows: await database?.operations.toArray() };
    });
    expect(after).toEqual({ version: 5, rows: before });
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
      operations: 'seq [type+pendingSeq] document.docNo entityId opId payload.orderId pendingSeq',
      diningTables: 'id',
      tickets: 'id tableId',
      ticketItems: 'id ticketId',
      ticketCancels: 'id ticketId',
      ticketSettlements: 'orderId itemId ticketId',
    });
  });
});
