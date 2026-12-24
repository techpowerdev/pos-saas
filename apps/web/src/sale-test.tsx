import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppShell, type NavItem } from './platform/index.ts';
import { openTestShop, type Scenario, scenarios } from './sale-test-data.ts';
import { SaleScreen } from './selling/index.ts';
import type { DeviceDatabase } from './sync/index.ts';

/**
 * หน้าลองขายด้วยร้านสมมติ ไม่อยู่ในแอปที่ปล่อย
 * เลือกได้ที่ท้ายที่อยู่ เช่น ?shop=no-vat&products=2000&text=large&stock=low
 */

const navItems = [
  { id: 'sale', label: 'ขาย', icon: 'sale' },
  { id: 'bills', label: 'บิล', icon: 'bill' },
  { id: 'products', label: 'สินค้า', icon: 'product', tabletOnly: true },
  { id: 'shift', label: 'ปิดกะ', icon: 'shift' },
  { id: 'report', label: 'รายงาน', icon: 'report' },
  { id: 'settings', label: 'ตั้งค่า', icon: 'settings', tabletOnly: true },
] as const satisfies readonly NavItem<string>[];

function SaleTest({ database }: { database: DeviceDatabase }) {
  const [page, setPage] = useState<(typeof navItems)[number]['id']>('sale');
  return (
    <AppShell items={navItems} current={page} onNavigate={setPage}>
      {page === 'sale' ? <SaleScreen database={database} /> : <p>หน้านี้ยังไม่มีในหน้าลองขาย</p>}
    </AppShell>
  );
}

const parameters = new URLSearchParams(location.search);
const scenario = scenarios.find((name) => name === parameters.get('shop')) ?? 'vat';
if (parameters.get('text') === 'large') document.documentElement.dataset.textSize = 'large';

const root = document.getElementById('root');
if (!root) throw new Error('ไม่พบ #root');
const reactRoot = createRoot(root);

async function show(shop: Scenario): Promise<void> {
  const total = Number(parameters.get('products') ?? 0);
  const database = await openTestShop(shop, total, parameters.get('stock') === 'low');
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
