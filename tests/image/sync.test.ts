import { randomUUID } from 'node:crypto';
import {
  type BillInput,
  calculateBill,
  type DocType,
  type OrderCreate,
  type PullResponse,
  type PushedOperation,
  type PushResponse,
} from '@pos/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DatabaseError } from '../../apps/api/src/platform/index.ts';
import { insert } from '../fixtures/shops.ts';
import { type Client, createHelpers, startApp } from './account-client.ts';
import { connect, queryAs } from './database.ts';

const running = startApp();
const { database, log } = running;
const { openShop, enroll } = createHelpers(running);
afterAll(running.close);

const admin = <Row extends object>(sql: string, values: unknown[] = []) =>
  queryAs<Row & Record<string, unknown>>('pos', 'pos', sql, values);
const count = async (table: string, shopId: string) => {
  const [row] = await admin<{ n: number }>(
    `SELECT count(*)::int AS n FROM pos.${table} WHERE shop_id = $1`,
    [shopId],
  );
  return row?.n;
};

/** เครื่องหนึ่งเครื่องที่เปิดกะและมีชุดเลขแล้ว */
type Till = {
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

type Send = Omit<PushedOperation, 'payload'> & { payload?: unknown };

const send = async (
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
const sendOne = async (till: Pick<Till, 'client' | 'deviceId'>, operation: Send) =>
  (await send(till, [operation])).results[0];

const now = () => new Date().toISOString();
const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const bangkokDate = (at: string) =>
  new Date(Date.parse(at) + 7 * 3_600_000).toISOString().slice(0, 10);

function shiftOpen(till: Pick<Till, 'staffId' | 'shiftId' | 'nextSeq'>): Send {
  return {
    opId: randomUUID(),
    seq: till.nextSeq(),
    type: 'shift.open',
    entityId: till.shiftId,
    occurredAt: now(),
    payload: { openedBy: till.staffId, openedAt: now(), openingFloatSatang: 100_000 },
  };
}

async function seriesOf(deviceId: string, docType: DocType): Promise<string> {
  const [series] = await admin<{ id: string }>(
    'SELECT id FROM pos.doc_series WHERE device_id = $1 AND doc_type = $2',
    [deviceId, docType],
  );
  return series?.id ?? '';
}

async function prepareTill(
  shop: Awaited<ReturnType<typeof openShop>>,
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

async function addProduct(shopId: string): Promise<string> {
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

async function openTill(): Promise<Till> {
  const shop = await openShop();
  return prepareTill(shop, await addProduct(shop.shopId));
}

function sale(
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
const saleCounts = (shopId: string) => Promise.all(saleTables.map((table) => count(table, shopId)));

describe('รับบิล', () => {
  it('บันทึกบิลครบทุกส่วน เติมต้นทุนเอง และตัดสต๊อก', async () => {
    const till = await openTill();
    const operation = sale(till, { discountApprovedBy: till.staffId });
    expect(await send(till, [operation], 4)).toMatchObject({
      results: [{ opId: operation.opId, status: 'applied', errorCode: null }],
    });
    expect(await saleCounts(till.shopId)).toEqual([1, 2, 1, 1, 2]);

    const [order] = await admin(
      `SELECT o.device_id, o.register_id, o.total_satang::int AS total, o.queue_no, d.doc_no::int AS doc_no
       FROM pos.orders o JOIN pos.documents d ON d.order_id = o.id WHERE o.id = $1`,
      [operation.entityId],
    );
    expect(order).toEqual({
      device_id: till.deviceId,
      register_id: till.registerId,
      total: operation.payload.totalSatang,
      queue_no: 'Q1',
      doc_no: operation.payload.document.docNo,
    });
    const items = await admin(
      `SELECT name, modifiers, unit_cost_satang::int AS cost FROM pos.order_items
       WHERE order_id = $1 ORDER BY line_no`,
      [operation.entityId],
    );
    expect(items).toEqual([
      { name: 'ชื่อตอนขาย', modifiers: [{ name: 'ไข่มุก', price_satang: 1000 }], cost: 2000 },
      { name: 'ชื่อตอนขาย', modifiers: [], cost: 2000 },
    ]);
    const [stock] = await admin(
      'SELECT on_hand_milli::int AS on_hand FROM pos.stock_balances WHERE product_id = $1',
      [till.productId],
    );
    expect(stock).toEqual({ on_hand: -3255 });
    const [device] = await admin('SELECT pending_ops FROM pos.devices WHERE id = $1', [
      till.deviceId,
    ]);
    expect(device).toEqual({ pending_ops: 3 });
  });

  it('ส่งบิลเดิมเรียงกันและพร้อมกันอย่างละ 10 ครั้งได้บิลเดียว', async () => {
    const till = await openTill();
    const [first, second] = [sale(till), sale(till)];
    const inOrder = [];
    for (let i = 0; i < 10; i++) inOrder.push((await sendOne(till, first))?.status);
    expect(inOrder).toEqual(['applied', ...Array(9).fill('duplicate')]);

    const together = await Promise.all(Array.from({ length: 10 }, () => sendOne(till, second)));
    expect(together.map((result) => result?.status).sort()).toEqual([
      'applied',
      ...Array(9).fill('duplicate'),
    ]);
    expect(await saleCounts(till.shopId)).toEqual([2, 4, 2, 2, 4]);
  });

  it('ราคาหรือหมวดภาษีของสินค้าเปลี่ยน เลิกขาย หรือลดทั้งบิล ยังรับ', async () => {
    const till = await openTill();
    await admin(
      `UPDATE pos.products SET price_satang = 1, tax_category = 'exempt', archived_at = now()
       WHERE id = $1`,
      [till.productId],
    );
    expect(await sendOne(till, sale(till))).toMatchObject({ status: 'applied' });
    const free = sale(till, { payments: [] }, { discount: { type: 'percent', bp: 10_000 } });
    expect(free.payload.totalSatang).toBe(0);
    expect(await sendOne(till, free)).toMatchObject({ status: 'applied' });
  });

  it('ร้านที่จด VAT รับเฉพาะอัตราของวันที่ขาย', async () => {
    const till = await openTill();
    const registeredId = randomUUID();
    await admin(
      `INSERT INTO pos.shop_tax_profiles
         (shop_id, id, effective_from, vat_registered, legal_name, tax_id, address)
       VALUES ($1, $2, '2026-10-01', true, 'บริษัท สมมติ จำกัด', '0000000000000', 'ที่อยู่สมมติ')`,
      [till.shopId, registeredId],
    );
    await admin(`UPDATE pos.shop_tax_profiles SET effective_from = '2026-01-01' WHERE id = $1`, [
      till.taxProfileId,
    ]);
    const registered = { ...till, taxProfileId: registeredId };
    expect(await sendOne(till, sale(registered, {}, { vatRateBp: 700 }))).toMatchObject({
      status: 'applied',
    });
    for (const vatRateBp of [null, 0, 1000]) {
      expect(await sendOne(till, sale(registered, {}, { vatRateBp }))).toMatchObject({
        errorCode: 'vat_rate_mismatch',
      });
    }
    // อ้างข้อมูลภาษีแถวเก่าที่ยังไม่จด VAT
    expect(await sendOne(till, sale(till, {}, { vatRateBp: 700 }))).toMatchObject({
      errorCode: 'vat_rate_mismatch',
    });
  });

  it('วันที่ขายเป็นวันก่อนหน้าได้ เพราะร้านปิดหลังเที่ยงคืน', async () => {
    const till = await openTill();
    const operation = sale(till, { businessDate: bangkokDate(daysFromNow(-1)) });
    expect(await sendOne(till, operation)).toMatchObject({ status: 'applied' });
  });

  it('ขายก่อนเวลาเปิดกะได้ไม่เกิน 1 วันพอดี', async () => {
    const till = await openTill();
    const openedAt = daysFromNow(0.8);
    const shift = { ...shiftOpen(till), entityId: randomUUID() };
    const payload = { openedBy: till.staffId, openedAt, openingFloatSatang: 0 };
    expect(await sendOne(till, { ...shift, payload })).toMatchObject({ status: 'applied' });
    const soldBefore = (ms: number) =>
      sale(till, {
        shiftId: shift.entityId,
        soldAt: new Date(Date.parse(openedAt) - ms).toISOString(),
      });
    expect(await sendOne(till, soldBefore(86_400_000))).toMatchObject({ status: 'applied' });
    expect(await sendOne(till, soldBefore(86_400_001))).toMatchObject({ errorCode: 'wrong_time' });
  });

  it('ออกเอกสารห่างจากเวลาขายได้ไม่เกิน 1 วันพอดี ทั้งก่อนและหลัง', async () => {
    const till = await openTill();
    for (const side of [-1, 1]) {
      const soldAt = daysFromNow(side * -0.5);
      const issuedAfter = (ms: number) => {
        const operation = sale(till, { soldAt });
        operation.payload.document.issuedAt = new Date(
          Date.parse(soldAt) + side * ms,
        ).toISOString();
        return operation;
      };
      expect(await sendOne(till, issuedAfter(86_400_000))).toMatchObject({ status: 'applied' });
      expect(await sendOne(till, issuedAfter(86_400_001))).toMatchObject({
        errorCode: 'wrong_time',
      });
    }
  });

  it('ร้านที่ไม่จด VAT ออกใบอย่างย่อไม่ได้', async () => {
    const till = await openTill();
    const seriesId = await seriesOf(till.deviceId, 'tax_abbreviated');
    const { document } = sale(till).payload;
    const operation = sale(till, {
      document: { ...document, seriesId, docType: 'tax_abbreviated', rdMachineCode: 'TEST-0000' },
    });
    expect(await sendOne(till, operation)).toMatchObject({ errorCode: 'vat_rate_mismatch' });
  });

  it('ค่าสมาชิกหมดอายุแล้วยังส่งและดึงได้', async () => {
    const till = await openTill();
    await admin(
      `INSERT INTO pos.entitlements (shop_id, plan, paid_until) VALUES ($1, 'fixture', '2020-01-01')`,
      [till.shopId],
    );
    expect(await sendOne(till, sale(till))).toMatchObject({ status: 'applied' });
    expect((await till.client.get('/v1/sync/pull?from=0')).body.context.entitlement).toEqual({
      plan: 'fixture',
      paidUntil: '2020-01-01',
      graceDays: 7,
    });
  });
});

describe('กักบิล', () => {
  let till: Till;
  let other: Till;
  beforeAll(async () => {
    [till, other] = [await openTill(), await openTill()];
  });

  const withPayload = (change: (payload: OrderCreate) => object) => () => {
    const operation = sale(till);
    return { ...operation, payload: { ...operation.payload, ...change(operation.payload) } };
  };
  const cases: [
    string,
    PushResponse['results'][number]['errorCode'],
    () => Send | Promise<Send>,
  ][] = [
    [
      'ยอดรวมผิด 1 สตางค์',
      'amount_mismatch',
      withPayload((p) => ({ totalSatang: p.totalSatang + 1 })),
    ],
    [
      'รับเงินไม่ครบ 1 สตางค์',
      'amount_mismatch',
      withPayload((p) => ({
        payments: p.payments.map((item) => ({ ...item, amountSatang: item.amountSatang - 1 })),
      })),
    ],
    [
      'ราคาตัวเลือกไม่ตรงยอด',
      'amount_mismatch',
      withPayload((p) => ({ lines: p.lines.map((line) => ({ ...line, modifiers: [] })) })),
    ],
    ['สูตรรุ่นที่ไม่รู้จัก', 'amount_mismatch', withPayload(() => ({ calcVersion: 99 }))],
    ['อัตรา VAT ไม่ตรง', 'vat_rate_mismatch', () => sale(till, {}, { vatRateBp: 700 })],
    ['กะที่ไม่มี', 'missing_reference', () => sale(till, { shiftId: randomUUID() })],
    ['กะของร้านอื่น', 'missing_reference', () => sale(till, { shiftId: other.shiftId })],
    ['คนขายของร้านอื่น', 'missing_reference', () => sale(till, { staffId: other.staffId })],
    [
      'คนอนุมัติของร้านอื่น',
      'missing_reference',
      () => sale(till, { discountApprovedBy: other.staffId }),
    ],
    [
      'สินค้าของร้านอื่น',
      'missing_reference',
      withPayload((p) => ({
        lines: p.lines.map((line) => ({ ...line, productId: other.productId })),
      })),
    ],
    [
      'ชุดเลขของร้านอื่น',
      'missing_reference',
      withPayload((p) => ({ document: { ...p.document, seriesId: other.seriesId } })),
    ],
    [
      'เลขเอกสารซ้ำ',
      'already_exists',
      async () => {
        const used = sale(till);
        expect(await sendOne(till, used)).toMatchObject({ status: 'applied' });
        const { docNo } = used.payload.document;
        return withPayload((p) => ({ document: { ...p.document, docNo } }))();
      },
    ],
    [
      'รหัสบิลซ้ำ',
      'already_exists',
      async () => {
        const used = sale(till);
        expect(await sendOne(till, used)).toMatchObject({ status: 'applied' });
        return { ...sale(till), entityId: used.entityId };
      },
    ],
    ['ขายล่วงหน้า 2 วัน', 'wrong_time', () => sale(till, { soldAt: daysFromNow(2) })],
    ['นาฬิกาย้อนไปปี 1970', 'wrong_time', () => sale(till, { soldAt: '1970-01-01T00:00:00Z' })],
    [
      'วันที่ขายห่างจากเวลาขาย 2 วัน',
      'wrong_time',
      () => sale(till, { businessDate: bangkokDate(daysFromNow(-2)) }),
    ],
    [
      'วันที่ขายเป็นวันพรุ่งนี้',
      'wrong_time',
      () => sale(till, { businessDate: bangkokDate(daysFromNow(1)) }),
    ],
    [
      'เลขเอกสารเกินลำดับงาน 1 เลข',
      'wrong_document_no',
      () => {
        const operation = sale(till);
        operation.payload.document.docNo = operation.seq + 1;
        return operation;
      },
    ],
    ['วันที่ฐานข้อมูลไม่รับ', 'invalid_payload', () => sale(till, { businessDate: '0000-01-01' })],
    ['มีช่องที่ไม่รู้จัก', 'invalid_payload', withPayload(() => ({ shopId: other.shopId }))],
    ['มีอักขระ NUL', 'invalid_payload', () => sale(till, { note: 'ก\u0000ข' })],
    ['เนื้อหาไม่ใช่บิล', 'invalid_payload', () => ({ ...sale(till), payload: 'ข้อความ' })],
    ['ชนิดงานที่ไม่รู้จัก', 'unknown_type', () => ({ ...sale(till), type: 'order.unknown' })],
  ];

  it.each(cases)('%s แล้วรับบิลถัดไปต่อ', async (_name, errorCode, prepare) => {
    const bad = await prepare();
    const before = await saleCounts(till.shopId);
    const { results } = await send(till, [bad, sale(till)]);
    expect(results).toMatchObject([
      { opId: bad.opId, status: 'quarantined', errorCode },
      { status: 'applied' },
    ]);
    const added = [1, 2, 1, 1, 2];
    expect(await saleCounts(till.shopId)).toEqual(before.map((n, i) => (n ?? 0) + (added[i] ?? 0)));
    // ส่งซ้ำได้คำตอบเดิม และเก็บฉบับเดียว
    expect(await sendOne(till, bad)).toMatchObject({ status: 'quarantined', errorCode });
    const [kept] = await admin(
      `SELECT q.error_code, q.entity_id, o.status FROM pos.sync_quarantine q
       JOIN pos.sync_ops o USING (shop_id, op_id) WHERE q.op_id = $1`,
      [bad.opId],
    );
    expect(kept).toEqual({ error_code: errorCode, entity_id: bad.entityId, status: 'quarantined' });
  });

  it('เก็บเนื้อหาเต็มเป็น snake_case', async () => {
    const bad = sale(till, { shiftId: randomUUID(), note: 'หมายเหตุสมมติ' });
    await sendOne(till, bad);
    const [kept] = await admin<{ payload: Record<string, unknown> }>(
      'SELECT payload, error_detail FROM pos.sync_quarantine WHERE op_id = $1',
      [bad.opId],
    );
    expect(kept?.error_detail).toBe('shiftId');
    expect(kept?.payload).toMatchObject({
      note: 'หมายเหตุสมมติ',
      total_satang: bad.payload.totalSatang,
      document: { doc_no: bad.payload.document.docNo },
    });
    expect(kept?.payload.lines).toHaveLength(2);
  });

  it('รหัสงานหรือลำดับเดิมแต่เนื้อหาต่าง เก็บฉบับใหม่และไม่แตะบิลเดิม', async () => {
    const original = sale(till);
    await sendOne(till, original);
    const [saved] = await admin('SELECT * FROM pos.orders WHERE id = $1', [original.entityId]);
    const sameId = { ...sale(till), opId: original.opId };
    const sameSeq = { ...sale(till), seq: original.seq };
    for (const operation of [sameId, sameId, sameSeq]) {
      expect(await sendOne(till, operation)).toMatchObject({
        status: 'quarantined',
        errorCode: 'operation_conflict',
      });
    }
    expect(await count('sync_conflicts', till.shopId)).toBe(2);
    expect(await admin('SELECT * FROM pos.orders WHERE id = $1', [original.entityId])).toEqual([
      saved,
    ]);
    expect(await sendOne(till, original)).toMatchObject({ status: 'duplicate' });
  });

  it('เครื่องอื่นในร้านใช้กะหรือชุดเลขของจุดนี้ไม่ได้', async () => {
    const { body: register } = await till.owner.post('/v1/registers', { name: 'จุดที่สอง' });
    const { device: client, deviceId } = await enroll(till.owner, register.id);
    const second = {
      ...till,
      client,
      deviceId,
      nextSeq: (() => {
        let n = 0;
        return () => ++n;
      })(),
    };
    expect(await sendOne(second, sale(second))).toMatchObject({ errorCode: 'missing_reference' });
    const own = { ...second, shiftId: randomUUID() };
    expect(await sendOne(own, shiftOpen(own))).toMatchObject({ status: 'applied' });
    expect(await sendOne(own, sale(own))).toMatchObject({ errorCode: 'missing_reference' });
  });

  it('log ไม่มีเนื้อหาบิล', async () => {
    await sendOne(till, sale(till, { shiftId: randomUUID(), note: 'ข้อความลับในบิล' }));
    expect(log.join('')).not.toContain('ข้อความลับในบิล');
  });
});

describe('ฐานข้อมูลขัดข้อง', () => {
  /** ทำให้คำสั่งที่มีข้อความนี้ล้มเหลว */
  const failing = (text: string, code: string, skip = 0) => {
    let seen = 0;
    return startApp({
      database: {
        ...database,
        withShop: (shopId, work) =>
          database.withShop(shopId, (tx) =>
            work({
              query: ((...args: [string, unknown[]]) => {
                if (args[0].includes(text) && seen++ >= skip) {
                  const error = new DatabaseError('จำลอง', 0, 'error');
                  error.code = code;
                  return Promise.reject(error);
                }
                return tx.query(...args);
              }) as typeof tx.query,
            }),
          ),
      },
    });
  };
  const through = async (till: Till, broken: ReturnType<typeof startApp>, operations: Send[]) => {
    const client = till.client.copy();
    Object.assign(client, { app: broken.app });
    return client.post('/v1/sync/push', {
      deviceId: till.deviceId,
      pendingCount: operations.length,
      operations,
    });
  };

  it('ล่มกลางชุด ตอบเฉพาะบิลที่บันทึกแล้ว และไม่กักบิลที่เหลือ', async () => {
    const till = await openTill();
    const operations = [sale(till), sale(till), sale(till)];
    const broken = failing('INSERT INTO pos.payments', '40P01', 1);
    const { status, body } = await through(till, broken, operations);
    expect(status).toBe(200);
    expect(body.results).toMatchObject([{ status: 'applied' }]);
    await broken.close();
    expect(await count('sync_quarantine', till.shopId)).toBe(0);
    expect((await send(till, operations)).results.map((result) => result.status)).toEqual([
      'duplicate',
      'applied',
      'applied',
    ]);
  });

  it('การเชื่อมต่อถูกตัดจริงระหว่างส่ง แอปยังอยู่ และส่งใหม่ได้ครบไม่ซ้ำ', async () => {
    const till = await openTill();
    const operations = Array.from({ length: 50 }, () => sale(till));
    let cuts = 0;
    let sending = true;
    const cut = async () => {
      while (sending) {
        const rows = await admin(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
           WHERE usename = 'pos_app' AND state <> 'idle' AND client_addr = (
             SELECT client_addr FROM pg_stat_activity WHERE pid = pg_backend_pid())`,
        );
        cuts += rows.length;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
    };
    const cutting = cut();
    for (let round = 0; round < 5; round++) {
      const { status } = await till.client.post('/v1/sync/push', {
        deviceId: till.deviceId,
        pendingCount: 50,
        operations,
      });
      expect([200, 500]).toContain(status);
    }
    sending = false;
    await cutting;
    expect(cuts).toBeGreaterThan(0);
    await send(till, operations);
    expect(await saleCounts(till.shopId)).toEqual([50, 100, 50, 50, 100]);
    expect(await count('sync_quarantine', till.shopId)).toBe(0);
  });

  it.each(['57P01', '42501', '42P01'])('รหัส %s ตั้งแต่บิลแรก ตอบ 500 และส่งใหม่ได้', async (code) => {
    const till = await openTill();
    const operation = sale(till);
    const broken = failing('INSERT INTO pos.payments', code);
    expect((await through(till, broken, [operation])).status).toBe(500);
    await broken.close();
    expect(await sendOne(till, operation)).toMatchObject({ status: 'applied' });
  });

  it('โค้ดผิดพลาดกับบิลเดียว กักไว้และแจ้งใน log', async () => {
    const till = await openTill();
    const broken = failing('INSERT INTO pos.payments', 'XX000');
    const operation = sale(till);
    const { body } = await through(till, broken, [operation]);
    expect(body.results).toMatchObject([{ status: 'quarantined', errorCode: 'internal_error' }]);
    expect(broken.log.join('')).toContain(operation.opId);
    await broken.close();
    expect(await saleCounts(till.shopId)).toEqual([0, 0, 0, 0, 0]);
  });
});

describe('เครื่องที่ถูกถอด', () => {
  it('ส่งบิลค้างเข้าที่กักได้ แต่ดึงข้อมูลไม่ได้ และหมดสิทธิ์หลัง 30 วัน', async () => {
    const till = await openTill();
    const sent = sale(till);
    await sendOne(till, sent);
    await till.owner.post(`/v1/devices/${till.deviceId}/revoke`);

    const held = sale(till);
    expect((await send(till, [sent, held])).results).toMatchObject([
      { status: 'duplicate' },
      { status: 'quarantined', errorCode: 'device_revoked' },
    ]);
    expect(await count('orders', till.shopId)).toBe(1);
    expect(await till.client.get('/v1/sync/pull?from=0')).toMatchObject({
      status: 401,
      body: { code: 'device_revoked' },
    });

    await admin(`UPDATE pos.devices SET revoked_at = now() - interval '31 days' WHERE id = $1`, [
      till.deviceId,
    ]);
    expect(
      await till.client.post('/v1/sync/push', {
        deviceId: till.deviceId,
        pendingCount: 0,
        operations: [],
      }),
    ).toMatchObject({ status: 401, body: { code: 'device_revoked' } });
  });

  it('รับหลังถูกถอดไม่เกิน 10,000 งาน', async () => {
    const till = await openTill();
    await till.owner.post(`/v1/devices/${till.deviceId}/revoke`);
    await admin(
      `INSERT INTO pos.sync_ops (shop_id, op_id, device_id, device_seq, op_type, payload_hash, status)
       SELECT $1, uuidv7(), $2, 100 + n, 'fixture', 'fixture', 'quarantined'
       FROM generate_series(1, 10000) n`,
      [till.shopId, till.deviceId],
    );
    const { status } = await till.client.post('/v1/sync/push', {
      deviceId: till.deviceId,
      pendingCount: 1,
      operations: [sale(till)],
    });
    expect(status).toBe(401);
  });
});

describe('คำขอที่ผิดรูปแบบ', () => {
  it.each([
    ['ไม่มีงาน', {}],
    ['JSON ซ้อนลึกเกินไป', JSON.parse(`${'['.repeat(60)}${']'.repeat(60)}`)],
  ])('ตอบ 400 เมื่อ%s', async (_name, payload) => {
    const till = await openTill();
    const { status, body } = await till.client.post('/v1/sync/push', payload);
    expect([status, body.code]).toEqual([400, 'bad_request']);
  });
});

it('ไม่รับคิวของเครื่องเดิมในนามเครื่องที่จับคู่ใหม่', async () => {
  const till = await openTill();
  const { status, body } = await till.client.post('/v1/sync/push', {
    deviceId: randomUUID(),
    pendingCount: 1,
    operations: [sale(till)],
  });
  expect([status, body.code]).toEqual([409, 'wrong_device']);
  expect(await count('orders', till.shopId)).toBe(0);
  expect(await count('sync_quarantine', till.shopId)).toBe(0);
});

describe('ดึงข้อมูลร้าน', () => {
  async function pullAll(client: Client, onPage = async (_page: PullResponse) => {}) {
    const pages: PullResponse[] = [];
    let from = 0;
    do {
      const { status, body } = await client.get(`/v1/sync/pull?from=${from}`);
      expect(status, JSON.stringify(body)).toBe(200);
      pages.push(body);
      await onPage(body);
      from = body.to;
    } while (pages.at(-1)?.hasMore);
    return pages;
  }

  it('เครื่องใหม่ได้สินค้า 2,000 รายการครบ แม้มีคนแก้ระหว่างดึง และไม่มีต้นทุน', async () => {
    const till = await openTill();
    await admin(
      `INSERT INTO pos.products (shop_id, id, name, price_satang)
       SELECT $1, uuidv7(), 'สินค้า ' || n, n FROM generate_series(1, 1999) n`,
      [till.shopId],
    );
    let edited = false;
    const pages = await pullAll(till.client, async () => {
      if (edited) return;
      edited = true;
      // แถวหนึ่งส่งไปแล้ว อีกแถวยังไม่ได้ส่ง
      await admin(
        `UPDATE pos.products SET price_satang = 777777
         WHERE shop_id = $1 AND name IN ('สินค้า 1', 'สินค้า 1999')`,
        [till.shopId],
      );
    });
    expect(pages.length).toBeGreaterThan(2);
    const products = new Map(
      pages.flatMap((page) => page.products).map((product) => [product.id, product]),
    );
    expect(products.size).toBe(2000);
    const changed = [...products.values()].filter((item) => item.priceSatang === 777777);
    expect(changed.map((item) => item.name).sort()).toEqual(['สินค้า 1', 'สินค้า 1999']);

    const [first] = pages;
    expect(first).toMatchObject({ shopId: till.shopId, deviceId: till.deviceId });
    expect([first?.shops, first?.taxProfiles, first?.staff].map((rows) => rows?.length)).toEqual([
      1, 1, 1,
    ]);
    expect(first?.context.docSeries).toHaveLength(5);
    expect(first?.context.docSeries).toContainEqual({
      id: till.seriesId,
      docType: 'receipt',
      prefix: 'R01A',
    });
    expect(first?.context.vatRates).toContainEqual({ effectiveFrom: '2026-10-01', rateBp: 700 });
    expect(JSON.stringify(pages)).not.toMatch(/cost|account/i);

    const last = pages.at(-1)?.to ?? 0;
    expect((await till.client.get(`/v1/sync/pull?from=${last}`)).body).toMatchObject({
      products: [],
      to: last,
      hasMore: false,
    });
    expect((await send(till, [])).lastRev).toBe(last);
  });

  it('รอการแก้ที่ยังไม่จบ จึงไม่ข้ามแถว', async () => {
    const till = await openTill();
    const start = (await pullAll(till.client)).at(-1)?.to ?? 0;
    const writer = await connect('pos');
    await writer.query('BEGIN');
    const id = randomUUID();
    await insert(writer, 'pos.products', {
      shop_id: till.shopId,
      id,
      name: 'บันทึกช้า',
      price_satang: 1,
    });
    const during = await till.client.get(`/v1/sync/pull?from=${start}`);
    expect(during.body).toMatchObject({ to: start, products: [] });
    await writer.query('COMMIT');
    await writer.end();
    const after = await till.client.get(`/v1/sync/pull?from=${start}`);
    expect(after.body.products).toMatchObject([{ id }]);
  });

  it('เลขที่มากกว่าเซิร์ฟเวอร์ตอบ 409 และเลขผิดรูปแบบตอบ 400', async () => {
    const till = await openTill();
    expect(await till.client.get('/v1/sync/pull?from=999999')).toMatchObject({
      status: 409,
      body: { code: 'cursor_ahead' },
    });
    for (const query of ['', '?from=', '?from=-1', '?from=1.5', '?from=1&from=2']) {
      expect((await till.client.get(`/v1/sync/pull${query}`)).status, query).toBe(400);
    }
  });
});

describe('ประวัติจากเครื่อง', () => {
  let till: Till;
  let other: Till;
  let cashierId: string;
  beforeAll(async () => {
    [till, other] = [await openTill(), await openTill()];
    const { body } = await till.owner.post('/v1/staff', { name: 'ฝน', pin: '4829' });
    cashierId = body.id;
  });

  const logsOf = (entityId: string) =>
    admin(
      `SELECT action, actor_staff_id, approved_by, device_id, after, occurred_at
       FROM pos.audit_logs WHERE entity_id = $1`,
      [entityId],
    );
  /** ยอดก่อนลด 200 บาท */
  const discounted = (satang: number, overrides: Partial<OrderCreate> = {}) => {
    const line = {
      unitPriceSatang: 10_000,
      modifiersSatang: 0,
      qtyMilli: 1000,
      taxCategory: 'vat',
    } as const;
    return sale(
      till,
      { staffId: cashierId, ...overrides },
      { lines: [line, line], discount: { type: 'amount', satang } },
    );
  };
  const discard = (change: object = {}, payload: object = {}): Send => ({
    opId: randomUUID(),
    seq: till.nextSeq(),
    type: 'audit.append',
    entityId: randomUUID(),
    occurredAt: now(),
    payload: {
      action: 'held_bill.discard',
      staffId: cashierId,
      itemCount: 2,
      totalSatang: 8500,
      ...payload,
    },
    ...change,
  });

  it('บิลที่ลดมีประวัติตามเวลาขาย ส่งซ้ำได้รายการเดียว และบิลที่ไม่ลดไม่มี', async () => {
    const soldAt = new Date(Date.now() - 3_600_000).toISOString();
    const operation = discounted(2000, { soldAt });
    expect(await sendOne(till, operation)).toMatchObject({ status: 'applied' });
    expect(await sendOne(till, operation)).toMatchObject({ status: 'duplicate' });
    expect(await logsOf(operation.entityId)).toEqual([
      {
        action: 'order.discount',
        actor_staff_id: cashierId,
        approved_by: null,
        device_id: till.deviceId,
        after: {
          receipt_no: expect.stringMatching(
            new RegExp(`-${String(operation.payload.document.docNo).padStart(6, '0')}$`),
          ),
          discount_satang: 2000,
          cap_bp: 1000,
          needs_approval: false,
        },
        occurred_at: new Date(soldAt),
      },
    ]);
    const plain = sale(till);
    await sendOne(till, plain);
    expect(await logsOf(plain.entityId)).toEqual([]);
  });

  it('ลดเกินเพดานยังรับบิล และรู้ว่ามีเจ้าของอนุมัติหรือไม่', async () => {
    const cases = [
      [discounted(2001), { needs_approval: true }, null],
      [
        discounted(2001, { discountApprovedBy: till.staffId }),
        { needs_approval: true },
        till.staffId,
      ],
      // คนขายอนุมัติให้ตัวเองไม่นับ
      [discounted(2001, { discountApprovedBy: cashierId }), { needs_approval: true }, null],
      [discounted(2001, { staffId: till.staffId }), { needs_approval: false }, null],
    ] as const;
    for (const [operation, after, approvedBy] of cases) {
      expect(await sendOne(till, operation)).toMatchObject({ status: 'applied' });
      expect(await logsOf(operation.entityId)).toMatchObject([{ after, approved_by: approvedBy }]);
    }
  });

  it('นับส่วนลดรายการรวมกับท้ายบิล และใช้เพดานตอนรับ', async () => {
    const line = {
      unitPriceSatang: 10_000,
      modifiersSatang: 0,
      qtyMilli: 1000,
      taxCategory: 'vat',
    } as const;
    const stacked = () =>
      sale(
        till,
        { staffId: cashierId },
        {
          lines: [{ ...line, discount: { type: 'amount', satang: 1000 } }, line],
          discount: { type: 'amount', satang: 1900 },
        },
      );
    const [first, second] = [stacked(), stacked()];
    await sendOne(till, first);
    await till.owner.patch('/v1/shop/settings', { discountCapBp: 2000 });
    await sendOne(till, second);
    await till.owner.patch('/v1/shop/settings', { discountCapBp: 1000 });
    const after = { discount_satang: 2900 };
    expect(await logsOf(first.entityId)).toMatchObject([
      { after: { ...after, cap_bp: 1000, needs_approval: true } },
    ]);
    expect(await logsOf(second.entityId)).toMatchObject([
      { after: { ...after, cap_bp: 2000, needs_approval: false } },
    ]);
  });

  it('บิลที่ถูกกักไม่มีประวัติส่วนลด', async () => {
    const bad = discounted(2000, { shiftId: randomUUID() });
    expect(await sendOne(till, bad)).toMatchObject({ status: 'quarantined' });
    expect(await logsOf(bad.entityId)).toEqual([]);
  });

  it('ลบบิลที่พักตอนไม่มีเน็ต ขึ้นในหน้าประวัติตามเวลาที่เกิด ส่งซ้ำได้รายการเดียว', async () => {
    const occurredAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const operation = discard({ occurredAt });
    expect(await sendOne(till, operation)).toMatchObject({ status: 'applied' });
    expect(await sendOne(till, operation)).toMatchObject({ status: 'duplicate' });
    const from = bangkokDate(daysFromNow(-1));
    const { body } = await till.owner.get(`/v1/audit-logs?from=${from}&topic=money`);
    const found = body.entries.filter(
      (entry: { action: string }) => entry.action === 'held_bill.discard',
    );
    expect(found).toMatchObject([
      {
        actor: { id: cashierId, name: 'ฝน' },
        approver: null,
        after: { itemCount: 2, totalSatang: 8500 },
        occurredAt,
      },
    ]);
    expect(Date.parse(found[0].receivedAt)).toBeGreaterThan(Date.parse(occurredAt) + 3_600_000);
  });

  it.each<[string, PushResponse['results'][number]['errorCode'], () => Send]>([
    ['เรื่องที่เซิร์ฟเวอร์เขียนเอง', 'invalid_payload', () => discard({}, { action: 'staff.update' })],
    ['ผู้อนุมัติที่เครื่องอ้างเอง', 'invalid_payload', () => discard({}, { approvedBy: till.staffId })],
    ['คนทำของร้านอื่น', 'missing_reference', () => discard({}, { staffId: other.staffId })],
    ['เวลาล่วงหน้า 2 วัน', 'wrong_time', () => discard({ occurredAt: daysFromNow(2) })],
  ])('กัก%s และไม่เขียนประวัติ', async (_name, errorCode, prepare) => {
    const operation = prepare();
    expect(await sendOne(till, operation)).toMatchObject({ status: 'quarantined', errorCode });
    expect(await logsOf(operation.entityId)).toEqual([]);
  });
});
