import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppShell, type NavItem } from './platform/index.ts';
import { openTestShop, type Scenario, scenarios } from './sale-test-data.ts';
import { type AskOwner, SaleScreen, type Seller } from './selling/index.ts';
import { testId } from './storage-test-data.ts';
import type { DeviceDatabase } from './sync/index.ts';
import { fillTables } from './table-test-data.ts';

/**
 * หน้าลองขายด้วยร้านสมมติ ไม่อยู่ในแอปที่ปล่อย
 * เลือกได้ที่ท้ายที่อยู่ เช่น ?shop=no-vat&products=2000&text=large&stock=low&shift=none
 * ใส่ tables=100 เพื่อเปิดใช้โต๊ะ และทุกโต๊ะมีลูกค้าโต๊ะละ 30 รายการ
 * ขายเป็นเจ้าของด้วย seller=owner และตั้งเพดานส่วนลดด้วย cap=5
 */

const navItems = [
  { id: 'sale', label: 'ขาย', icon: 'sale' },
  { id: 'bills', label: 'บิล', icon: 'bill' },
  { id: 'products', label: 'สินค้า', icon: 'product', tabletOnly: true },
  { id: 'shift', label: 'กะ', icon: 'shift' },
  { id: 'report', label: 'รายงาน', icon: 'report' },
  { id: 'settings', label: 'ตั้งค่า', icon: 'settings', tabletOnly: true },
] as const satisfies readonly NavItem<string>[];

const parameters = new URLSearchParams(location.search);
const seller: Seller = {
  id: testId(12, 1),
  role: parameters.get('seller') === 'owner' ? 'owner' : 'cashier',
  discountCapBp: Number(parameters.get('cap') ?? 10) * 100,
};
/** หน้านี้ไม่มีพนักงานจริง จึงใช้คำถามของเบราว์เซอร์แทนการใส่ PIN */
const askOwner: AskOwner = async ({ title }) =>
  confirm(`จำลองเจ้าของใส่ PIN: ${title}`)
    ? { approvedBy: 'owner', approvedAt: new Date().toISOString() }
    : null;

function SaleTest({ database }: { database: DeviceDatabase }) {
  const [page, setPage] = useState<(typeof navItems)[number]['id']>('sale');
  return (
    <AppShell items={navItems} current={page} onNavigate={setPage}>
      {page === 'sale' ? (
        <SaleScreen
          database={database}
          seller={seller}
          askOwner={askOwner}
          onRenew={() => setPage('settings')}
        />
      ) : (
        <p>หน้านี้ยังไม่มีในหน้าลองขาย</p>
      )}
    </AppShell>
  );
}

const scenario = scenarios.find((name) => name === parameters.get('shop')) ?? 'vat';
if (parameters.get('text') === 'large') document.documentElement.dataset.textSize = 'large';

const root = document.getElementById('root');
if (!root) throw new Error('ไม่พบ #root');
const reactRoot = createRoot(root);

async function show(shop: Scenario): Promise<void> {
  const total = Number(parameters.get('products') ?? 0);
  const tableTotal = Number(parameters.get('tables') ?? 0);
  const database = await openTestShop(shop, total, {
    hasLowStock: parameters.get('stock') === 'low',
    hasShift: parameters.get('shift') !== 'none',
    tableTotal,
  });
  if (tableTotal > 0) await fillTables(database, tableTotal, 30);
  reactRoot.render(
    <StrictMode>
      <SaleTest database={database} />
    </StrictMode>,
  );
}

/** ให้ชุดทดสอบเปลี่ยนเครื่องขณะเปิดหน้าขายอยู่ */
export type ShowShop = typeof show;
Object.assign(window, { showShop: show });
await show(scenario);
