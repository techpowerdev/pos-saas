import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { type ApplyUpdate, Button, Card, Notice, startOfflineApp } from './platform/index.ts';
import * as data from './storage-test-data.ts';
import * as sync from './sync/index.ts';
import styles from './ui-gallery.module.css';

/** หน้าทดสอบข้อมูลในเครื่อง ใช้กับชุดทดสอบและเครื่องจริง ไม่อยู่ในแอปที่ปล่อย ข้อมูลทั้งหมดสมมติ */

const productTotal = 2000;
const saleTotal = 1000;

type Summary = {
  products: number;
  readMs: number;
  pending: number;
  lastSeq: number;
  inOrder: boolean;
  persisted: boolean;
};

async function summarize(database: sync.DeviceDatabase): Promise<Summary> {
  const start = performance.now();
  const { products } = await sync.readCatalog(database);
  const readMs = performance.now() - start;
  const pending = await sync.readPending(database, 100_000);
  const { persisted } = await sync.storageStatus();
  return {
    products: products.length,
    readMs,
    pending: pending.length,
    lastSeq: pending.at(-1)?.seq ?? 0,
    inOrder: pending.every(({ seq }, index) => seq === index + 1),
    persisted,
  };
}

async function fillProducts(database: sync.DeviceDatabase): Promise<string> {
  const { cursor } = await sync.readPullProgress(database);
  const start = performance.now();
  for (const page of data.catalogPages(productTotal, 500, cursor)) {
    await sync.applyPull(database, page);
  }
  return `เติมสินค้าใช้ ${Math.round(performance.now() - start)} มิลลิวินาที`;
}

async function recordSales(database: sync.DeviceDatabase, count: number): Promise<string> {
  const times: number[] = [];
  for (let n = 0; n < count; n += 1) {
    const start = performance.now();
    await sync.recordOperations(database, [data.testSale(crypto.randomUUID())]);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  const at = (part: number) => (times[Math.floor((times.length - 1) * part)] ?? 0).toFixed(1);
  return `บันทึก ${count} งาน ค่ากลาง ${at(0.5)} และ 95% ไม่เกิน ${at(0.95)} มิลลิวินาทีต่องาน`;
}

function StorageTest() {
  const database = useRef<sync.DeviceDatabase | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [message, setMessage] = useState('กำลังเปิดข้อมูลในเครื่อง');
  const [busy, setBusy] = useState(true);
  const [update, setUpdate] = useState<{ apply: ApplyUpdate } | null>(null);

  const run = useCallback(async (work: () => Promise<string>) => {
    setBusy(true);
    try {
      setMessage(await work());
      if (database.current) setSummary(await summarize(database.current));
    } catch (error) {
      setMessage(error instanceof sync.LocalError ? `ผิดพลาด: ${error.code}` : 'ผิดพลาด');
    }
    setBusy(false);
  }, []);

  useEffect(() => {
    void startOfflineApp((apply) => setUpdate({ apply }));
    void run(async () => {
      const onOutdated = () => setMessage('มีแท็บรุ่นใหม่กว่าเปิดอยู่ โหลดหน้านี้ใหม่');
      const current =
        (await sync.openCurrentDevice({ onOutdated })) ??
        (await sync.enrollDevice(data.testDevice(), { onOutdated }));
      database.current = current;
      return 'พร้อมทดสอบ';
    });
  }, [run]);

  const withDatabase = (work: (db: sync.DeviceDatabase) => Promise<string>) => () =>
    void run(async () => (database.current ? work(database.current) : 'ยังไม่ได้เปิดฐานข้อมูล'));

  return (
    <main className={styles.page}>
      <h1>ทดสอบข้อมูลในเครื่อง</h1>
      <p role="status">{message}</p>
      {update && (
        <Notice>
          มีรุ่นใหม่รออยู่
          <Button size="small" onClick={update.apply}>
            เปลี่ยนรุ่น
          </Button>
        </Notice>
      )}
      <Card>
        <div className={styles.stack}>
          <Button disabled={busy} onClick={withDatabase(fillProducts)}>
            เติมสินค้า {productTotal.toLocaleString('en')} รายการ
          </Button>
          <Button disabled={busy} onClick={withDatabase((db) => recordSales(db, 1))}>
            บันทึก 1 งาน
          </Button>
          <Button disabled={busy} onClick={withDatabase((db) => recordSales(db, saleTotal))}>
            บันทึก {saleTotal.toLocaleString('en')} งาน
          </Button>
        </div>
      </Card>
      {summary && (
        <Card>
          <ul aria-label="ผลที่อ่านจากเครื่อง">
            <li>
              สินค้า {summary.products} รายการ อ่านใช้ {Math.round(summary.readMs)} มิลลิวินาที
            </li>
            <li>งานรอส่ง {summary.pending} งาน</li>
            <li>ลำดับล่าสุด {summary.lastSeq}</li>
            <li>{summary.inOrder ? 'ลำดับต่อเนื่องครบ' : 'ลำดับข้ามหรือซ้ำ'}</li>
            <li>{summary.persisted ? 'เบราว์เซอร์เก็บข้อมูลถาวร' : 'เบราว์เซอร์อาจล้างข้อมูลเอง'}</li>
          </ul>
        </Card>
      )}
    </main>
  );
}

export type StorageTestApi = typeof sync & typeof data;
Object.assign(window, { storageTest: { ...sync, ...data } satisfies StorageTestApi });

const root = document.getElementById('root');
if (!root) throw new Error('ไม่พบ #root');

createRoot(root).render(
  <StrictMode>
    <StorageTest />
  </StrictMode>,
);
