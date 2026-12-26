import type { BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncStatus } from '../../apps/web/src/sync/index.ts';
import { FakeApi, pairingCode } from './fake-api.ts';
import { expectAccessible, startWeb } from './web.ts';

let web: Awaited<ReturnType<typeof startWeb>>;
let context: BrowserContext;
let page: Page;
let api: FakeApi;
const pageErrors: Error[] = [];
const OTHER_SHOP = '00000000-0000-4000-8000-000000000091';
const broken = () => FakeApi.refuse(500, 'internal', 'ระบบขัดข้อง');

beforeAll(async () => {
  web = await startWeb();
});
afterAll(() => web?.close());

beforeEach(async () => {
  pageErrors.length = 0;
  api = new FakeApi();
  context = await web.browser.newContext({ viewport: { width: 1280, height: 800 } });
  context.setDefaultTimeout(10_000);
  await api.attach(context);
  page = await newPage();
});
afterEach(async () => {
  await context.close();
  expect(pageErrors).toEqual([]);
});

async function newPage(): Promise<Page> {
  const opened = await context.newPage();
  opened.on('pageerror', (error) => pageErrors.push(error));
  return opened;
}

const button = (name: string | RegExp, target = page) =>
  target.getByRole('button', { name, exact: typeof name === 'string' });
const heading = (name: string, target = page) => target.getByRole('heading', { name, exact: true });

async function useCode() {
  await page.getByLabel('รหัสจับคู่ 8 หลัก').fill(pairingCode);
  await button('จับคู่เครื่อง').click();
  await heading('ใครกำลังขาย').waitFor();
}
async function pair() {
  await page.goto(web.origin);
  await button('จับคู่เครื่องนี้กับร้าน').click();
  await useCode();
}
async function reopen() {
  await page.close();
  page = await newPage();
  await page.goto(web.origin);
}
/** เจ้าของถอดเครื่อง แล้วใส่รหัสใหม่ในเบราว์เซอร์เดิม */
async function pairAgain() {
  if (api.me.device) api.me.device.status = 'revoked';
  await reopen();
  await button('ใส่รหัสจับคู่ใหม่').click();
  await useCode();
}
function run<T>(code: string, target = page): Promise<T> {
  return target.evaluate(`(async () => {
    const { deviceStore } = await import('/src/account/device-store.ts');
    const sync = await import('/src/sync/index.ts');
    const data = await import('/src/storage-test-data.ts');
    const database = await deviceStore.database();
    ${code}
  })()`);
}
const sell = (count: number) =>
  run<string[]>(
    `const operations = Array.from({ length: ${count} }, () => data.testSale(crypto.randomUUID()));
     await sync.recordOperations(database, operations);
     return operations.map(({ opId }) => opId);`,
  );
const status = () => run<SyncStatus>('return sync.readSyncStatus(database);');
const sendPrevious = () => run<boolean>('return sync.sendPreviousNow();');
const previousBecomes = (previous: Partial<SyncStatus['previous']>) =>
  vi.waitFor(async () => expect((await status()).previous).toMatchObject(previous), {
    timeout: 15_000,
    interval: 50,
  });
const deviceId = () => api.me.device?.deviceId ?? '';
/** จับคู่ ขายโดยส่งไม่ได้ แล้วจับคู่ใหม่ คืนรหัสงานที่ค้าง */
async function leaveBills(count: number) {
  api.refusePush = broken;
  await pair();
  const held = await sell(count);
  await pairAgain();
  await previousBecomes({ waiting: count });
  return held;
}
const sent = () => [...api.received.keys()];

describe('ส่งบิลค้างจากการจับคู่ครั้งก่อน', () => {
  it('ส่งเองในชื่อเครื่องเดิมตามลำดับเดิม และบิลใหม่ไม่ต้องรอ', async () => {
    api.refusePush = broken;
    await pair();
    const oldId = deviceId();
    const held = await sell(2);
    await pairAgain();
    await previousBecomes({ waiting: 2 });

    // คิวเดิมยังส่งไม่ได้ แต่บิลของเครื่องใหม่ผ่าน
    const isHeld = (opId: string) => held.includes(opId);
    api.refusePush = (operations) =>
      operations.some(({ opId }) => isHeld(opId)) ? broken() : null;
    const [fresh] = await sell(1);
    await vi.waitFor(() => expect(sent()).toEqual([fresh]), { timeout: 10_000 });
    expect((await status()).previous.waiting).toBe(2);

    api.refusePush = () => null;
    expect(await sendPrevious()).toBe(true);
    await previousBecomes({ waiting: 0 });
    expect(sent()).toEqual([fresh, ...held]);
    expect(held.map((opId) => api.received.get(opId)?.seq)).toEqual([1, 2]);
    expect(api.pushedDevices.filter((id) => id === oldId).length).toBeGreaterThan(0);
    expect((await status()).pending).toBe(0);
  });

  it('จับคู่ใหม่สองครั้งติดกัน บิลของทุกครั้งถึงระบบตามลำดับในเครื่องนั้น', async () => {
    const first = await leaveBills(2);
    const second = await sell(3);
    await pairAgain();
    await previousBecomes({ waiting: 5 });
    api.refusePush = () => null;
    expect(await sendPrevious()).toBe(true);
    // รอบอัตโนมัติที่ค้างอยู่อาจส่งคิวที่สองสำเร็จก่อน เพราะคิวหนึ่งล้มไม่ขวางอีกคิว
    expect(sent().filter((opId) => first.includes(opId))).toEqual(first);
    expect(sent().filter((opId) => second.includes(opId))).toEqual(second);
    expect(api.received.size).toBe(5);
    await previousBecomes({ waiting: 0 });
  });

  it('เน็ตหลุดหลังเซิร์ฟเวอร์บันทึกแล้ว และปิดแอประหว่างรอคำตอบ ส่งต่อจนครบโดยไม่ซ้ำ', async () => {
    const held = await leaveBills(120);
    let replies = 0;
    let arrived = () => {};
    const closing = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    api.beforePushReply = async () => {
      if (api.received.size === 0) return true;
      replies += 1;
      if (replies === 1) return false;
      if (replies === 2) arrived();
      return replies !== 2;
    };
    api.refusePush = () => null;
    void sendPrevious().catch(() => {});
    await closing;
    await reopen();
    await heading('ใครกำลังขาย').waitFor();
    await previousBecomes({ waiting: 0 });
    expect(sent()).toEqual(held);
  });

  it('ฐานเดิมที่แอปรุ่นก่อนมีโต๊ะสร้างไว้ ปรับโครงแล้วส่งครบ', async () => {
    api.refusePush = broken;
    await pair();
    const oldId = deviceId();
    const held = await sell(2);
    await pairAgain();
    await previousBecomes({ waiting: 2 });
    // หน้าที่ไม่มีแอป ฐานจึงไม่ถูกเปิดค้างไว้
    await page.goto(`${web.origin}/@vite/client`);
    const stores = await page.evaluate(async (name) => {
      const open = (version?: number, onUpgrade?: (request: IDBOpenDBRequest) => void) =>
        new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(name, version);
          request.onupgradeneeded = () => onUpgrade?.(request);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      const read = (database: IDBDatabase, store: string) =>
        new Promise<unknown[]>((resolve) => {
          const request = database.transaction(store).objectStore(store).getAll();
          request.onsuccess = () => resolve(request.result);
        });
      const current = await open();
      const kept = [...current.objectStoreNames].filter((store) => !store.startsWith('ticket'));
      const rows = await Promise.all(
        kept.map(async (store) => {
          const { keyPath, indexNames } = current.transaction(store).objectStore(store);
          const indexes = [...indexNames].map((index) => {
            const found = current.transaction(store).objectStore(store).index(index);
            return { index, path: found.keyPath, unique: found.unique };
          });
          return { store, keyPath, indexes, values: await read(current, store) };
        }),
      );
      current.close();
      await new Promise<void>((resolve) => {
        indexedDB.deleteDatabase(name).onsuccess = () => resolve();
      });
      const old = await open(30, ({ result }) => {
        for (const { store, keyPath, indexes, values } of rows) {
          const created = result.createObjectStore(store, { keyPath });
          for (const { index, path, unique } of indexes)
            created.createIndex(index, path, { unique });
          for (const value of values) created.put(value);
        }
      });
      const names = [...old.objectStoreNames];
      old.close();
      return names;
    }, `pos-${oldId}`);
    expect(stores).toContain('operations');
    expect(stores).not.toContain('tickets');

    api.refusePush = () => null;
    await reopen();
    await heading('ใครกำลังขาย').waitFor();
    await previousBecomes({ waiting: 0 });
    expect(sent()).toEqual(held);
  });

  it('ไม่มีเน็ตยังเห็นจำนวนที่ค้าง และส่งเองเมื่อต่อเน็ต', async () => {
    const held = await leaveBills(2);
    api.online = false;
    await context.setOffline(true);
    await sendPrevious();
    await previousBecomes({ waiting: 2 });
    api.refusePush = () => null;
    api.online = true;
    await context.setOffline(false);
    await previousBecomes({ waiting: 0 });
    expect(sent()).toEqual(held);
  });

  it('สองแท็บส่งแต่ละงานครั้งเดียว', async () => {
    const held = await leaveBills(60);
    const other = await newPage();
    await other.goto(web.origin);
    await heading('ใครกำลังขาย', other).waitFor();
    api.pushSizes.length = 0;
    api.refusePush = () => null;
    const send = (target: Page) => run('return sync.sendPreviousNow();', target);
    expect(await Promise.all([send(page), send(other)])).toEqual([true, true]);
    expect(sent()).toEqual(held);
    expect(api.pushSizes.reduce((sum, size) => sum + size, 0)).toBe(60);
  });

  it('เครื่องเดิมที่ไม่มีงานค้างแจ้งว่าส่งครบหนึ่งครั้ง แล้วไม่ถามอีก', async () => {
    await pair();
    const oldId = deviceId();
    await pairAgain();
    const reports = () => api.pushedDevices.filter((id) => id === oldId).length;
    api.pushedDevices.length = 0;
    expect(await sendPrevious()).toBe(true);
    expect(reports()).toBeLessThanOrEqual(1);
    const before = reports();
    await reopen();
    await heading('ใครกำลังขาย').waitFor();
    expect(await sendPrevious()).toBe(true);
    expect(reports()).toBe(before);
    expect(
      await run('return indexedDB.databases().then((all) => all.map(({ name }) => name));'),
    ).toContain(`pos-${oldId}`);
  });

  it('พื้นที่เต็มจนเขียนลงเครื่องไม่ได้ ยังส่งบิลค้างถึงเซิร์ฟเวอร์', async () => {
    const held = await leaveBills(2);
    await page.evaluate(() => {
      IDBObjectStore.prototype.put = () => {
        throw new DOMException('เต็ม', 'QuotaExceededError');
      };
    });
    api.refusePush = () => null;
    expect(await sendPrevious()).toBe(false);
    expect(sent()).toEqual(held);
    await reopen();
    await heading('ใครกำลังขาย').waitFor();
    await previousBecomes({ waiting: 0 });
    expect(sent()).toEqual(held);
  });

  it('งานที่เซิร์ฟเวอร์ไม่รับคำขอไม่ขวางงานอื่น และขึ้นว่าต้องดูแล', async () => {
    const [bad = '', good] = await leaveBills(2);
    api.refusePush = (operations) =>
      operations.some(({ opId }) => opId === bad)
        ? FakeApi.refuse(400, 'bad_request', 'ข้อมูลไม่ถูกต้อง')
        : null;
    expect(await sendPrevious()).toBe(true);
    await previousBecomes({ waiting: 1, stuck: 1 });
    expect(sent()).toEqual([good]);
    await button(/^เจ้าของสมมติ/).click();
    for (const digit of '482915') await button(digit).click();
    await button('รอส่ง 1 รายการ ต้องดูแล').click();
    await page.getByRole('dialog').getByText('ระบบยังไม่รับ 1 รายการ').waitFor();
    api.refusePush = () => null;
    await button('ลองส่งอีกครั้ง').click();
    await previousBecomes({ waiting: 0, stuck: 0 });
  });

  it('ฐานเก่าหนึ่งฐานเปิดไม่ได้ ฐานอื่นยังส่งและนับถูก', async () => {
    const held = await leaveBills(2);
    // ชื่อเรียงก่อนทุกฐาน และรุ่นสูงกว่าที่แอปรู้จักโดยไม่มีตารางที่ต้องใช้
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const name = 'pos-00000000-0000-4000-8000-000000000001';
          const opening = indexedDB.open(name, 9990);
          opening.onsuccess = () => {
            opening.result.close();
            resolve();
          };
        }),
    );
    api.refusePush = () => null;
    expect(await sendPrevious()).toBe(false);
    await previousBecomes({ waiting: 0 });
    expect(sent()).toEqual(held);
  });
});

describe('ส่งแทนไม่ได้', () => {
  const pill = (name: string) => button(name);
  const panel = () => page.getByRole('dialog', { name: 'การส่งข้อมูล' });
  const enter = async () => {
    await button(/^เจ้าของสมมติ/).click();
    for (const digit of '482915') await button(digit).click();
  };

  it('ของร้านอื่นไม่ถูกส่ง ไม่ถูกลบ และบอกแค่จำนวน', async () => {
    api.refusePush = broken;
    await pair();
    const oldId = deviceId();
    await sell(2);
    api.shopId = OTHER_SHOP;
    await pairAgain();
    // ก่อนจับคู่ใหม่ เครื่องเดิมยังลองส่งของตัวเองได้
    api.pushedDevices.length = 0;
    await reopen();
    await heading('ใครกำลังขาย').waitFor();
    api.refusePush = () => null;
    expect(await sendPrevious()).toBe(true);
    await previousBecomes({ waiting: 0, refused: 0, otherShop: 2 });
    expect(sent()).toEqual([]);
    expect(api.pushedDevices).not.toContain(oldId);
    await enter();
    await pill('ส่งครบแล้ว').click();
    await panel().getByText('ของร้านอื่น 2 รายการ').waitFor();
    await expectAccessible(page);
  });

  it('เซิร์ฟเวอร์ไม่ให้ส่งแทน บิลยังอยู่ เครื่องใหม่ยังขายได้ และกดลองใหม่ได้', async () => {
    const held = await leaveBills(2);
    const [oldId = ''] = api.previousDeviceIds;
    api.previousDeviceIds.length = 0;
    api.refusePush = () => null;
    expect(await sendPrevious()).toBe(true);
    await previousBecomes({ waiting: 0, refused: 2 });
    const [fresh] = await sell(1);
    await vi.waitFor(() => expect(sent()).toEqual([fresh]), { timeout: 10_000 });

    await enter();
    await pill('ส่งครบแล้ว ต้องดูแล').click();
    await panel().getByText('ระบบไม่รับ 2 รายการจากการจับคู่ครั้งก่อน').waitFor();
    api.previousDeviceIds.push(oldId);
    await panel().getByRole('button', { name: 'ลองส่งอีกครั้ง' }).click();
    await panel().getByText('ระบบไม่รับ').waitFor({ state: 'detached' });
    // คำเตือนหายตั้งแต่เริ่มลองใหม่ ก่อนส่งเสร็จ
    await previousBecomes({ waiting: 0, refused: 0 });
    expect(sent()).toEqual([fresh, ...held]);
  });

  it('เครื่องเดิมถูกถอดเกิน 30 วัน ไม่ทำให้เครื่องปัจจุบันถูกถอด', async () => {
    const held = await leaveBills(1);
    api.refusePush = (operations) =>
      operations.some(({ opId }) => held.includes(opId))
        ? FakeApi.refuse(401, 'device_revoked', 'เครื่องนี้ถูกถอดออกจากร้านแล้ว')
        : null;
    await sendPrevious();
    await previousBecomes({ refused: 1 });
    await reopen();
    await heading('ใครกำลังขาย').waitFor();
    await sell(1);
    await vi.waitFor(() => expect(api.received.size).toBe(1), { timeout: 10_000 });
  });
});

const screens = [360, 600, 1280].flatMap((width) =>
  (['normal', 'large'] as const).map((size) => ({ width, size })),
);
describe.each(screens)('จอ $width px ตัวหนังสือ $size', ({ width, size }) => {
  const check = async (name: string) => {
    await page.evaluate((value) => {
      document.documentElement.dataset.textSize = value;
    }, size);
    await expectAccessible(page);
    await page.screenshot({
      path: `test-results/ui/previous-${name}-${width}-${size}.png`,
      fullPage: true,
    });
  };

  it('ป้ายรอส่งและหน้าจับคู่บอกเรื่องบิลค้าง', async () => {
    await page.setViewportSize({ width, height: 800 });
    api.refusePush = broken;
    await pair();
    await sell(3);
    if (api.me.device) api.me.device.status = 'revoked';
    await page.reload();
    await button('ใส่รหัสจับคู่ใหม่').click();
    await page.getByText('ถ้าจับคู่กับร้านเดิม แอปจะส่งต่อ').waitFor();
    await check('pair');
    await useCode();
    await previousBecomes({ waiting: 3 });
    await sell(1);
    await button(/^เจ้าของสมมติ/).click();
    for (const digit of '482915') await button(digit).click();
    await button('รอส่ง 4 รายการ').click();
    const section = page.getByRole('region', { name: 'จากการจับคู่ครั้งก่อน' });
    await section.getByText('รอส่ง 3 รายการ').waitFor();
    await check('panel');
  });

  it('หน้าเครื่องขายบอกเครื่องเดิมที่ยังไม่ยืนยันว่าส่งครบ', async () => {
    await page.setViewportSize({ width, height: 800 });
    api.enrollDevice();
    api.me = { device: null, owner: null };
    const [register] = api.registers;
    if (!register) throw new Error('ไม่มีจุดคิดเงิน');
    const previous = (n: number, label: string, pendingOps: number) => ({
      ...{ id: `00000000-0000-4000-8000-00000000050${n}`, label, pendingOps },
      ...{ lastSeenAt: '2026-12-24T03:00:00.000Z', acceptedUntil: '2027-01-23T03:00:00.000Z' },
    });
    register.previousDevices = [previous(1, 'แท็บเล็ตหน้าร้านเครื่องแรก', 3), previous(2, 'มือถือ', 0)];

    api.signInAs('otp');
    await page.goto(web.origin);
    await heading('เครื่องขาย').waitFor();
    const list = page.getByRole('listitem').filter({ hasText: 'ส่งได้ถึง' });
    await expect.poll(() => list.count()).toBe(2);
    const [first = '', second = ''] = await list.allInnerTexts();
    expect(first).toContain('แจ้งว่ามีบิลรอส่ง 3 บิล');
    expect(first).toContain('23 ม.ค.');
    expect(second).toContain('ไม่มีบิลที่แจ้งว่ารอส่ง');
    await check('devices');
    for (const name of ['เปลี่ยนเครื่อง', 'ถอดเครื่อง']) {
      await button(name).click();
      await page.getByRole('dialog').getByText('ยังส่งต่อได้อีก 30 วัน').waitFor();
      await check(name === 'ถอดเครื่อง' ? 'revoke' : 'replace');
      await page.getByRole('dialog').getByRole('button', { name: 'ปิด' }).click();
    }
  });
});
