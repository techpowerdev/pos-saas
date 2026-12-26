import type { ShopTransaction } from '../../apps/api/src/platform/index.ts';

/** ร้านสมมติที่ทุกงานใช้ร่วมกัน ห้ามใส่ข้อมูลของร้านหรือลูกค้าจริง */
export type FixtureShop = {
  key: string;
  name: string;
  businessType: 'cafe' | 'retail';
  vatRegistered: boolean;
};

export const cafe: FixtureShop = {
  key: 'a',
  name: 'ร้านกาแฟสมมติ',
  businessType: 'cafe',
  vatRegistered: true,
};
export const grocery: FixtureShop = {
  key: 'b',
  name: 'ร้านของชำสมมติ',
  businessType: 'retail',
  vatRegistered: false,
};

const kinds = [
  'shop',
  'taxProfile',
  'branch',
  'register',
  'device',
  'owner',
  'cashier',
  'series',
  'refundSeries',
  'category',
  'product',
  'barcode',
  'modifierGroup',
  'modifier',
  'shift',
  'cashMovement',
  'order',
  'refund',
  'document',
  'refundDocument',
  'stockMovement',
  'syncOp',
  'syncConflict',
  'auditLog',
  'subscriptionPayment',
  'subscriptionNotice',
  'diningTable',
  'ticket',
  'ticketRound',
  'ticketItem',
  'ticketCancel',
] as const;

/** รหัสคงที่ของข้อมูลในร้าน เช่น idOf(cafe, 'product') */
export function idOf(shop: FixtureShop, kind: (typeof kinds)[number]): string {
  const index = (kinds.indexOf(kind) + 1).toString(16).padStart(11, '0');
  return `01900000-0000-7000-8000-${shop.key}${index}`;
}

type Row = Record<string, unknown>;

/** ชื่อตารางและคอลัมน์มาจากโค้ดทดสอบเท่านั้น ส่วนค่าส่งเป็นพารามิเตอร์ */
export async function insert(tx: ShopTransaction, table: string, row: Row): Promise<void> {
  const columns = Object.keys(row);
  await tx.query(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
    Object.values(row),
  );
}

export type BillLine = {
  unit: number;
  modifiers?: number;
  qty?: number;
  lineDiscount?: number;
  billDiscount?: number;
  serviceCharge?: number;
  exempt?: boolean;
};
export type Bill = {
  id: string;
  lines: BillLine[];
  serviceChargeBp?: number;
  vat?: { rateBp: number; vatable: number; exempt: number; amount: number };
};

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** บันทึกบิลที่จ่ายเงินสดพอดี ยอด VAT ผู้เรียกเป็นคนกำหนด เพื่อใช้ทดสอบค่าที่ผิดได้ */
export async function insertBill(
  tx: ShopTransaction,
  shop: FixtureShop,
  bill: Bill,
  overrides: Row = {},
): Promise<number> {
  const shopId = idOf(shop, 'shop');
  const lines = bill.lines.map((line) => {
    const gross = (line.unit + (line.modifiers ?? 0)) * (line.qty ?? 1);
    const items = gross - (line.lineDiscount ?? 0);
    const net = items - (line.billDiscount ?? 0) + (line.serviceCharge ?? 0);
    return { ...line, gross, items, net };
  });
  const total = sum(lines.map((line) => line.net));
  const now = new Date();

  await insert(tx, 'pos.orders', {
    shop_id: shopId,
    id: bill.id,
    branch_id: idOf(shop, 'branch'),
    register_id: idOf(shop, 'register'),
    device_id: idOf(shop, 'device'),
    shift_id: idOf(shop, 'shift'),
    staff_id: idOf(shop, 'cashier'),
    channel: 'counter',
    sold_at: now,
    business_date: '2026-12-24',
    items_satang: sum(lines.map((line) => line.items)),
    bill_discount_satang: sum(lines.map((line) => line.billDiscount ?? 0)),
    service_charge_bp: bill.serviceChargeBp ?? 0,
    service_charge_satang: sum(lines.map((line) => line.serviceCharge ?? 0)),
    total_satang: total,
    vat_rate_bp: bill.vat?.rateBp ?? null,
    vatable_gross_satang: bill.vat?.vatable ?? 0,
    exempt_satang: bill.vat?.exempt ?? 0,
    vat_satang: bill.vat?.amount ?? 0,
    line_count: lines.length,
    calc_version: 1,
    payload_hash: 'fixture',
    ...overrides,
  });
  for (const [index, line] of lines.entries()) {
    await insertBillLine(tx, shop, bill.id, index + 1, line);
  }
  await insert(tx, 'pos.payments', {
    shop_id: shopId,
    order_id: bill.id,
    seq: 1,
    method: 'cash',
    amount_satang: total,
    tendered_satang: total,
    confirmed_by: 'staff',
    paid_at: now,
  });
  return total;
}

export async function insertBillLine(
  tx: ShopTransaction,
  shop: FixtureShop,
  orderId: string,
  lineNo: number,
  line: BillLine,
): Promise<void> {
  const gross = (line.unit + (line.modifiers ?? 0)) * (line.qty ?? 1);
  await insert(tx, 'pos.order_items', {
    shop_id: idOf(shop, 'shop'),
    order_id: orderId,
    line_no: lineNo,
    product_id: idOf(shop, 'product'),
    name: 'สินค้าสมมติ',
    sell_by: 'piece',
    unit_name: 'ชิ้น',
    unit_price_satang: line.unit,
    modifiers_satang: line.modifiers ?? 0,
    qty_milli: (line.qty ?? 1) * 1000,
    gross_satang: gross,
    line_discount_satang: line.lineDiscount ?? 0,
    bill_discount_satang: line.billDiscount ?? 0,
    service_charge_satang: line.serviceCharge ?? 0,
    net_satang:
      gross - (line.lineDiscount ?? 0) - (line.billDiscount ?? 0) + (line.serviceCharge ?? 0),
    tax_category: line.exempt ? 'exempt' : 'vat',
    track_stock: true,
  });
}

/** คืนรายการแรกของบิล ถ้าบิลมี VAT ผู้เรียกกำหนดยอดภาษีใน overrides */
export async function insertRefund(
  tx: ShopTransaction,
  shop: FixtureShop,
  refund: { id: string; orderId: string; qty: number; amount: number },
  overrides: Row = {},
): Promise<void> {
  const shopId = idOf(shop, 'shop');
  await insert(tx, 'pos.refunds', {
    shop_id: shopId,
    id: refund.id,
    order_id: refund.orderId,
    register_id: idOf(shop, 'register'),
    device_id: idOf(shop, 'device'),
    shift_id: idOf(shop, 'shift'),
    kind: 'refund',
    reason: 'ทดสอบ',
    staff_id: idOf(shop, 'cashier'),
    approved_by: idOf(shop, 'owner'),
    refunded_at: new Date(),
    business_date: '2026-12-24',
    line_count: 1,
    total_satang: refund.amount,
    method: 'cash',
    payload_hash: 'fixture',
    ...overrides,
  });
  await insertRefundLine(tx, shop, refund, 1);
}

export async function insertRefundLine(
  tx: ShopTransaction,
  shop: FixtureShop,
  refund: { id: string; orderId: string; qty: number; amount: number },
  lineNo: number,
): Promise<void> {
  await insert(tx, 'pos.refund_items', {
    shop_id: idOf(shop, 'shop'),
    refund_id: refund.id,
    order_id: refund.orderId,
    line_no: lineNo,
    qty_milli: refund.qty * 1000,
    net_satang: refund.amount,
    restock: false,
  });
}

/** สร้างร้านพร้อมข้อมูลในทุกตารางที่ API เขียนได้ */
export async function seedShop(tx: ShopTransaction, shop: FixtureShop): Promise<void> {
  const shopId = idOf(shop, 'shop');
  const now = new Date();
  const add = (table: string, row: Row) => insert(tx, `pos.${table}`, { shop_id: shopId, ...row });

  await insert(tx, 'pos.shops', { id: shopId, name: shop.name, business_type: shop.businessType });
  await add('shop_tax_profiles', {
    id: idOf(shop, 'taxProfile'),
    effective_from: '2026-01-01',
    vat_registered: shop.vatRegistered,
    ...(shop.vatRegistered && {
      legal_name: 'บริษัท สมมติ จำกัด',
      tax_id: '0000000000000',
      address: 'ที่อยู่สมมติ',
    }),
  });
  await add('branches', { id: idOf(shop, 'branch'), name: 'สำนักงานใหญ่' });
  await add('registers', {
    id: idOf(shop, 'register'),
    branch_id: idOf(shop, 'branch'),
    code: '01',
    name: 'หน้าร้าน',
    ...(shop.vatRegistered && {
      tax_mode: 'abbreviated',
      rd_machine_code: 'TEST-0000',
      rd_approved_from: '2026-01-01',
    }),
  });
  await add('devices', {
    id: idOf(shop, 'device'),
    register_id: idOf(shop, 'register'),
    label: 'แท็บเล็ตสมมติ',
  });
  for (const role of ['owner', 'cashier'] as const) {
    await add('staff', { id: idOf(shop, role), name: role, role, pin_hash: 'fixture' });
  }
  const series = { register_id: idOf(shop, 'register'), device_id: idOf(shop, 'device') };
  const docType = shop.vatRegistered ? 'tax_abbreviated' : 'receipt';
  await add('doc_series', {
    id: idOf(shop, 'series'),
    ...series,
    doc_type: docType,
    prefix: shop.vatRegistered ? 'A01A' : 'R01A',
  });
  await add('doc_series', {
    id: idOf(shop, 'refundSeries'),
    ...series,
    doc_type: 'refund_slip',
    prefix: 'V01A',
  });

  await add('categories', { id: idOf(shop, 'category'), name: 'หมวดสมมติ' });
  await add('products', {
    id: idOf(shop, 'product'),
    category_id: idOf(shop, 'category'),
    name: 'สินค้าสมมติ',
    price_satang: 5000,
    track_stock: true,
  });
  await add('product_barcodes', {
    id: idOf(shop, 'barcode'),
    product_id: idOf(shop, 'product'),
    barcode: '0000000000000',
  });
  await add('product_costs', {
    product_id: idOf(shop, 'product'),
    effective_from: now,
    cost_satang: 2000,
  });
  await add('modifier_groups', { id: idOf(shop, 'modifierGroup'), name: 'ท็อปปิง' });
  await add('modifiers', {
    id: idOf(shop, 'modifier'),
    group_id: idOf(shop, 'modifierGroup'),
    name: 'ไข่มุก',
    price_satang: 1000,
  });
  await add('product_modifier_groups', {
    product_id: idOf(shop, 'product'),
    group_id: idOf(shop, 'modifierGroup'),
  });

  await add('shifts', {
    id: idOf(shop, 'shift'),
    ...series,
    opened_by: idOf(shop, 'cashier'),
    opened_at: now,
    opening_float_satang: 100_000,
  });
  await add('cash_movements', {
    id: idOf(shop, 'cashMovement'),
    shift_id: idOf(shop, 'shift'),
    staff_id: idOf(shop, 'cashier'),
    kind: 'pay_in',
    amount_satang: 10_000,
    reason: 'เพิ่มเงินทอน',
    occurred_at: now,
  });

  const vat = shop.vatRegistered
    ? { rateBp: 700, vatable: 10_700, exempt: 0, amount: 700 }
    : undefined;
  await insertBill(tx, shop, {
    id: idOf(shop, 'order'),
    lines: [{ unit: 10_700 }],
    ...(vat && { vat }),
  });
  await insertRefund(
    tx,
    shop,
    { id: idOf(shop, 'refund'), orderId: idOf(shop, 'order'), qty: 1, amount: 10_700 },
    vat && { vatable_gross_satang: 10_700, vat_satang: 700 },
  );
  const document = {
    doc_no: 1,
    order_id: idOf(shop, 'order'),
    tax_profile_id: idOf(shop, 'taxProfile'),
    rd_machine_code: shop.vatRegistered ? 'TEST-0000' : null,
    issued_at: now,
    business_date: '2026-12-24',
  };
  await add('documents', {
    id: idOf(shop, 'document'),
    series_id: idOf(shop, 'series'),
    doc_type: docType,
    ...document,
  });
  await add('documents', {
    id: idOf(shop, 'refundDocument'),
    series_id: idOf(shop, 'refundSeries'),
    doc_type: 'refund_slip',
    refund_id: idOf(shop, 'refund'),
    ...document,
  });
  await add('shift_closings', {
    shift_id: idOf(shop, 'shift'),
    closed_by: idOf(shop, 'cashier'),
    closed_at: now,
    counted_satang: 110_000,
    expected_satang: 110_000,
  });
  await add('day_closings', {
    register_id: idOf(shop, 'register'),
    device_id: idOf(shop, 'device'),
    business_date: '2026-12-24',
    closed_by: idOf(shop, 'cashier'),
    closed_at: now,
    totals: {},
  });

  await add('stock_movements', {
    id: idOf(shop, 'stockMovement'),
    branch_id: idOf(shop, 'branch'),
    product_id: idOf(shop, 'product'),
    delta_milli: 10_000,
    reason: 'opening',
    source_id: idOf(shop, 'stockMovement'),
    occurred_at: now,
  });
  await add('sync_ops', {
    op_id: idOf(shop, 'syncOp'),
    device_id: idOf(shop, 'device'),
    device_seq: 1,
    op_type: 'order.create',
    payload_hash: 'fixture',
    status: 'quarantined',
  });
  await add('sync_quarantine', {
    op_id: idOf(shop, 'syncOp'),
    payload: {},
    error_code: 'fixture',
  });
  await add('sync_conflicts', {
    id: idOf(shop, 'syncConflict'),
    device_id: idOf(shop, 'device'),
    op_id: idOf(shop, 'syncOp'),
    device_seq: 1,
    op_type: 'order.create',
    entity_id: idOf(shop, 'order'),
    occurred_at: now,
    payload_hash: 'fixture-other',
    payload: {},
  });
  await add('audit_logs', {
    id: idOf(shop, 'auditLog'),
    action: 'fixture',
    entity: 'shop',
    occurred_at: now,
  });
  await add('subscription_notices', {
    id: idOf(shop, 'subscriptionNotice'),
    plan: 'month',
    amount_satang: 10_000,
    payer_name: 'ผู้โอนสมมติ',
    transferred_at: now,
    created_by: idOf(shop, 'owner'),
  });
}

/** สิทธิ์ใช้งานเขียนได้เฉพาะบทบาท pos_billing */
export async function seedBilling(client: ShopTransaction, shop: FixtureShop): Promise<void> {
  const shopId = idOf(shop, 'shop');
  await insert(client, 'pos.subscription_payments', {
    shop_id: shopId,
    id: idOf(shop, 'subscriptionPayment'),
    plan: 'fixture',
    amount_satang: 0,
    period_from: '2026-12-01',
    period_to: '2027-01-01',
    method: 'fixture',
    recorded_by: 'fixture',
    paid_at: new Date(),
  });
  await insert(client, 'pos.entitlements', {
    shop_id: shopId,
    plan: 'fixture',
    paid_until: '2027-01-01',
  });
}

/** แยกจาก seedShop เพราะชุดทดสอบ migration ใส่ข้อมูลร้านลงฐานรุ่นที่ยังไม่มีโต๊ะ */
export async function seedDiningTable(tx: ShopTransaction, shop: FixtureShop): Promise<void> {
  await insert(tx, 'pos.dining_tables', {
    id: idOf(shop, 'diningTable'),
    shop_id: idOf(shop, 'shop'),
    branch_id: idOf(shop, 'branch'),
    name: 'โต๊ะ 1',
  });
}

/** โต๊ะที่คิดเงินบิลตัวอย่างไปแล้ว แยกจาก seedShop ด้วยเหตุผลเดียวกับโต๊ะ */
export async function seedTicket(tx: ShopTransaction, shop: FixtureShop): Promise<void> {
  const shopId = idOf(shop, 'shop');
  const staff = idOf(shop, 'cashier');
  const deviceId = idOf(shop, 'device');
  const ticket = idOf(shop, 'ticket');
  const item = idOf(shop, 'ticketItem');
  const at = new Date();
  await insert(tx, 'pos.ticket_revs', { shop_id: shopId, last_rev: 1 });
  await insert(tx, 'pos.tickets', {
    shop_id: shopId,
    id: ticket,
    table_id: idOf(shop, 'diningTable'),
    table_name: 'โต๊ะ 1',
    opened_by: staff,
    opened_at: at,
    is_open: false,
    rev: 1,
  });
  await insert(tx, 'pos.ticket_items', {
    shop_id: shopId,
    id: item,
    ticket_id: ticket,
    round_id: idOf(shop, 'ticketRound'),
    position: 0,
    device_id: deviceId,
    ordered_by: staff,
    ordered_at: at,
    qty_milli: 2000,
    line: {},
    rev: 1,
  });
  await insert(tx, 'pos.ticket_cancels', {
    shop_id: shopId,
    id: idOf(shop, 'ticketCancel'),
    item_id: item,
    qty_milli: 1000,
    reason: 'out_of_stock',
    device_id: deviceId,
    cancelled_by: staff,
    cancelled_at: at,
    rev: 1,
  });
  await insert(tx, 'pos.ticket_settlements', {
    shop_id: shopId,
    order_id: idOf(shop, 'order'),
    item_id: item,
    qty_milli: 1000,
    rev: 1,
  });
}
