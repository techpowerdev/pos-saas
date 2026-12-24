import { randomUUID } from 'node:crypto';
import {
  type BillInput,
  calculateBill,
  type DocType,
  type OrderCreate,
  type PushedOperation,
  type PushResponse,
} from '@pos/core';
import { expect } from 'vitest';
import type { Client, createHelpers } from './account-client.ts';
import { queryAs } from './database.ts';

export const admin = <Row extends object>(sql: string, values: unknown[] = []) =>
  queryAs<Row & Record<string, unknown>>('pos', 'pos', sql, values);
export const count = async (table: string, shopId: string) => {
  const [row] = await admin<{ n: number }>(
    `SELECT count(*)::int AS n FROM pos.${table} WHERE shop_id = $1`,
    [shopId],
  );
  return row?.n;
};

/** เครื่องหนึ่งเครื่องที่เปิดกะและมีชุดเลขแล้ว */
export type Till = {
  client: Client;
  shopId: string;
  deviceId: string;
  registerId: string;
  staffId: string;
  owner: Client;
  productId: string;
  taxProfileId: string;
  seriesId: string;
  shiftId: string;
  nextSeq: () => number;
};

export type Send = Omit<PushedOperation, 'payload'> & { payload?: unknown };

export const send = async (
  till: Pick<Till, 'client' | 'deviceId'>,
  operations: Send[],
  pendingCount?: number,
) => {
  const { status, body } = await till.client.post('/v1/sync/push', {
    deviceId: till.deviceId,
    pendingCount: pendingCount ?? operations.length,
    operations,
  });
  expect(status, JSON.stringify(body)).toBe(200);
  return body as PushResponse;
};
export const sendOne = async (till: Pick<Till, 'client' | 'deviceId'>, operation: Send) =>
  (await send(till, [operation])).results[0];

export const now = () => new Date().toISOString();
export const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
export const bangkokDate = (at: string) =>
  new Date(Date.parse(at) + 7 * 3_600_000).toISOString().slice(0, 10);

export function shiftOpen(till: Pick<Till, 'staffId' | 'shiftId' | 'nextSeq'>): Send {
  return {
    opId: randomUUID(),
    seq: till.nextSeq(),
    type: 'shift.open',
    entityId: till.shiftId,
    occurredAt: now(),
    payload: { openedBy: till.staffId, openedAt: now(), openingFloatSatang: 100_000 },
  };
}

export async function addProduct(shopId: string): Promise<string> {
  const id = randomUUID();
  await admin(
    `INSERT INTO pos.products (shop_id, id, name, price_satang, track_stock)
     VALUES ($1, $2, 'สินค้าสมมติ', 5000, true)`,
    [shopId, id],
  );
  await admin(
    `INSERT INTO pos.product_costs (shop_id, product_id, effective_from, cost_satang)
     VALUES ($1, $2, now() - interval '2 hours', 1500), ($1, $2, now() - interval '1 hour', 2000),
            ($1, $2, now() + interval '1 hour', 9900)`,
    [shopId, id],
  );
  return id;
}

export async function seriesOf(deviceId: string, docType: DocType): Promise<string> {
  const [series] = await admin<{ id: string }>(
    'SELECT id FROM pos.doc_series WHERE device_id = $1 AND doc_type = $2',
    [deviceId, docType],
  );
  return series?.id ?? '';
}

export function sale(
  till: Till,
  overrides: Partial<OrderCreate> = {},
  bill: Partial<BillInput> = {},
): Send & { payload: OrderCreate } {
  const { lines, ...totals } = calculateBill({
    vatRateBp: null,
    lines: [
      { unitPriceSatang: 5000, modifiersSatang: 1000, qtyMilli: 2000, taxCategory: 'vat' },
      { unitPriceSatang: 3333, modifiersSatang: 0, qtyMilli: 1255, taxCategory: 'exempt' },
    ],
    ...bill,
  });
  const at = now();
  const soldAt = overrides.soldAt ?? at;
  const seq = till.nextSeq();
  return {
    opId: randomUUID(),
    seq,
    type: 'order.create',
    entityId: randomUUID(),
    occurredAt: at,
    payload: {
      ...totals,
      shiftId: till.shiftId,
      staffId: till.staffId,
      channel: 'counter',
      queueNo: 'Q1',
      soldAt,
      businessDate: bangkokDate(soldAt),
      note: null,
      discountApprovedBy: null,
      lines: lines.map((line) => ({
        ...line,
        productId: till.productId,
        name: 'ชื่อตอนขาย',
        sellBy: 'piece',
        unitName: 'ชิ้น',
        modifiers: line.modifiersSatang
          ? [{ name: 'ไข่มุก', priceSatang: line.modifiersSatang }]
          : [],
        trackStock: true,
      })),
      payments: [
        {
          method: 'cash',
          amountSatang: totals.totalSatang,
          tenderedSatang: totals.totalSatang + 100,
          confirmedBy: 'staff',
          externalRef: null,
          paidAt: at,
        },
      ],
      document: {
        id: randomUUID(),
        seriesId: till.seriesId,
        // เลขสูงสุดที่เครื่องออกได้จริง
        docNo: seq,
        docType: 'receipt',
        taxProfileId: till.taxProfileId,
        rdMachineCode: null,
        issuedAt: at,
      },
      ...overrides,
    },
  };
}

const saleTables = ['orders', 'order_items', 'payments', 'documents', 'stock_movements'];
export const saleCounts = (shopId: string) =>
  Promise.all(saleTables.map((table) => count(table, shopId)));

type Helpers = Pick<ReturnType<typeof createHelpers>, 'openShop' | 'enroll'>;

/** เครื่องที่พร้อมขายในร้านใหม่ */
export function createTills({ openShop, enroll }: Helpers) {
  async function prepareTill(
    shop: Awaited<ReturnType<Helpers['openShop']>>,
    productId: string,
  ): Promise<Till> {
    const { device: client, deviceId } = await enroll(shop.owner, shop.registerId);
    const [profile] = await admin<{ id: string }>(
      'SELECT id FROM pos.shop_tax_profiles WHERE shop_id = $1',
      [shop.shopId],
    );
    let seq = 0;
    const till: Till = {
      client,
      deviceId,
      shopId: shop.shopId,
      registerId: shop.registerId,
      staffId: shop.ownerId,
      owner: shop.owner,
      productId,
      taxProfileId: profile?.id ?? '',
      seriesId: await seriesOf(deviceId, 'receipt'),
      shiftId: randomUUID(),
      nextSeq: () => ++seq,
    };
    expect(await sendOne(till, shiftOpen(till))).toMatchObject({ status: 'applied' });
    return till;
  }

  async function openTill(): Promise<Till> {
    const shop = await openShop();
    return prepareTill(shop, await addProduct(shop.shopId));
  }

  return { prepareTill, openTill };
}
