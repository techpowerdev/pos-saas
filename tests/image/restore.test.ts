import { randomUUID } from 'node:crypto';
import {
  type AuditPage,
  type MissingRange,
  type OrderCreate,
  type PullResponse,
  type PushResponse,
  pullResponseSchema,
  type SalesReport,
} from '@pos/core';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createAuthDatabase,
  createBillingDatabase,
  createDatabase,
} from '../../apps/api/src/platform/index.ts';
import { type Client, createHelpers, startApp } from './account-client.ts';
import { compose } from './compose.ts';
import { connect, databaseUrl, queryAs } from './database.ts';
import { closing, moving, ready, refunding, wholeBill } from './shift-operations.ts';
import {
  addProduct,
  admin,
  bangkokDate,
  count,
  createTills,
  now,
  type Send,
  sale,
  send,
  shiftOpen,
  type Till,
} from './till.ts';

const RESTORED = 'resend_restored';
const DUMP = '/tmp/resend.dump';

const before = startApp();
/** API ที่คำขอถัดไปไปถึง สลับหลังกู้โดยเบราว์เซอร์เดิมและคุกกี้เดิมยังใช้ต่อ */
let current = before;
const app = {
  inject: (request: InjectOptions) => current.app.inject(request),
} as unknown as FastifyInstance;
const helpers = createHelpers({ app, sms: before.sms });
const { openTill, prepareTill } = createTills(helpers);
const closers = [before.close];
afterAll(async () => {
  for (const close of closers) await close();
});

const script = (name: string, database: string, ...args: string[]) => {
  const url = databaseUrl('pos_owner', database).replace(/:\d+\//, ':5432/');
  return compose('exec', '-T', '-e', `DATABASE_URL=${url}`, 'db', `/scripts/${name}.sh`, ...args);
};
const restored = <Row extends object>(sql: string, values: unknown[] = []) =>
  queryAs<Row & Record<string, unknown>>('pos', RESTORED, sql, values);

/** กู้ลงฐานใหม่ แล้วให้ทุกคำขอหลังจากนี้ไปที่ฐานนั้น */
async function restore(restoreNo: string): Promise<void> {
  await queryAs('pos', 'postgres', `DROP DATABASE IF EXISTS ${RESTORED} WITH (FORCE)`);
  await queryAs('pos', 'postgres', `CREATE DATABASE ${RESTORED} OWNER pos_owner`);
  await script('restore', RESTORED, DUMP, restoreNo);
  const databases = {
    database: createDatabase(databaseUrl('pos_app', RESTORED), () => {}),
    auth: createAuthDatabase(databaseUrl('pos_auth', RESTORED), () => {}),
    billing: createBillingDatabase(databaseUrl('pos_billing', RESTORED), () => {}),
  };
  current = startApp({
    ...databases,
    sendSms: async (phone, text) => {
      before.sms.push({ phone, text });
    },
  });
  closers.unshift(current.close, ...Object.values(databases).map((database) => database.close));
}

const pushAfter = async (
  { client, deviceId }: Pick<Till, 'client' | 'deviceId'>,
  operations: Send[],
  lastSavedOpId: string,
) => {
  const { status, body } = await client.post('/v1/sync/push', {
    deviceId,
    pendingCount: operations.length,
    operations,
    lastSavedOpId,
  });
  expect(status, JSON.stringify(body)).toBe(200);
  return body as PushResponse;
};
const salesOf = async ({ owner }: Till) => {
  const { status, body } = await owner.get('/v1/reports/sales?period=today');
  expect(status).toBe(200);
  return body as SalesReport;
};
const stockOf = async ({ client }: Till) => {
  const { body } = await client.get('/v1/sync/stock');
  return (body.balances as { productId: string; onHandMilli: number }[]).sort((a, b) =>
    a.productId < b.productId ? -1 : 1,
  );
};
const statuses = ({ results }: PushResponse) => results.map(({ status }) => status);
const inRange = (ranges: MissingRange[], seq: number) =>
  ranges.some(({ from, to }) => seq >= from && (to === null || seq <= to));
const receiptPrefix = async (deviceId: string) =>
  (
    await restored<{ prefix: string }>(
      `SELECT prefix FROM pos.doc_series WHERE device_id = $1 AND doc_type = 'receipt'`,
      [deviceId],
    )
  )[0]?.prefix;
const soldFrom = (order: Send & { payload: OrderCreate }, productId: string) => {
  for (const line of order.payload.lines) line.productId = productId;
  return order;
};

describe('กู้ฐานข้อมูลย้อนหลังหลังขายไปแล้ว', () => {
  /** ขายบิลของโต๊ะที่ `second` สั่ง */
  let first: Till;
  /** คืนเงินบิลของ `first` */
  let second: Till;
  let sentByFirst: Send[];
  let sentBySecond: Send[];
  let newProductId: string;
  let report: SalesReport;
  let stock: Awaited<ReturnType<typeof stockOf>>;
  let backedUpAt: number;
  /** ร้านที่จับคู่เครื่องหลังเวลาสำรอง */
  let paired: { owner: Client; registerId: string; prefix: string | undefined };
  let cursor: number;

  beforeAll(async () => {
    const shop = await helpers.openShop();
    const productId = await addProduct(shop.shopId);
    first = await ready(await prepareTill(shop, productId));
    const { body: register } = await shop.owner.post('/v1/registers', { name: 'จุดที่สอง' });
    second = await ready(await prepareTill({ ...shop, registerId: register.id }, productId));
    await send(first, [sale(first)]);
    const table = { id: randomUUID(), name: 'โต๊ะ 1' };
    await shop.owner.post('/v1/tables', { tables: [{ ...table, zone: null }] });
    const late = await helpers.openShop();

    backedUpAt = Date.now();
    await script('backup', 'pos', DUMP);

    // กะใหม่ สินค้าใหม่ และทุกอย่างต่อจากนี้ไม่อยู่ในสำเนา
    newProductId = await addProduct(shop.shopId);
    const close = closing(first);
    first = { ...first, shiftId: randomUUID() };
    const itemId = randomUUID();
    const ordered: Send = {
      opId: randomUUID(),
      seq: second.nextSeq(),
      type: 'ticket.order',
      entityId: randomUUID(),
      occurredAt: now(),
      payload: {
        table,
        openedBy: second.staffId,
        openedAt: now(),
        orderedBy: second.staffId,
        items: [
          {
            id: itemId,
            qtyMilli: 1000,
            line: {
              productId,
              name: 'ลาเต้',
              sellBy: 'piece',
              unitName: 'แก้ว',
              modifiers: [],
              modifiersSatang: 0,
              unitPriceSatang: 5000,
              taxCategory: 'vat',
              trackStock: true,
            },
          },
        ],
      },
    };
    const refunded = sale(first);
    const tableBill = sale(
      first,
      {
        channel: 'dine_in',
        queueNo: null,
        table,
        ticketItems: [{ itemId, qtyMilli: 1000 }],
      },
      {
        lines: [{ unitPriceSatang: 5000, modifiersSatang: 0, qtyMilli: 1000, taxCategory: 'vat' }],
      },
    );
    sentByFirst = [
      close,
      { ...shiftOpen(first), seq: close.seq + 1 },
      // ลำดับของสองบิลข้างบนออกไปก่อนแล้ว จึงเรียงใหม่ให้ต่อหลังกะ
      refunded,
      tableBill,
      soldFrom(sale(first), newProductId),
      moving(first),
    ].map((operation, index) => ({ ...operation, seq: close.seq + index }));
    for (const { payload, seq } of sentByFirst) {
      const document = (payload as Partial<OrderCreate>).document;
      if (document) document.docNo = seq;
    }
    const refund = refunding(second, refunded, wholeBill(refunded));
    // นับหลังขายครบ บิลที่หายจึงรวมในจำนวนนี้แล้ว
    const count: Send = {
      opId: randomUUID(),
      seq: second.nextSeq(),
      type: 'stock.move',
      entityId: randomUUID(),
      occurredAt: now(),
      payload: {
        kind: 'count',
        productId,
        qtyMilli: 10_000,
        staffId: second.staffId,
        approvedBy: second.staffId,
      },
    };
    sentBySecond = [ordered, refund, count];
    const replies = [
      await send(second, sentBySecond.slice(0, 1)),
      await send(first, sentByFirst),
      await send(second, sentBySecond.slice(1)),
    ];
    expect(new Set(replies.flatMap(statuses))).toEqual(new Set(['applied']));
    report = await salesOf(first);
    stock = await stockOf(first);
    expect(stock).toContainEqual({ productId, onHandMilli: 10_000 });
    cursor = (await first.client.get('/v1/sync/pull?from=0')).body.to;
    const { deviceId } = await helpers.enroll(late.owner, late.registerId);
    const [series] = await admin<{ prefix: string }>(
      `SELECT prefix FROM pos.doc_series WHERE device_id = $1 AND doc_type = 'receipt'`,
      [deviceId],
    );
    paired = { ...late, prefix: series?.prefix };

    await restore('1');
  });

  it('สคริปต์กู้บันทึกเวลาที่สำรองเอง', async () => {
    const rows = await restored<{ restored_to: Date }>('SELECT restored_to FROM ref.restores');
    expect(rows).toHaveLength(1);
    expect(Math.abs((rows[0]?.restored_to.getTime() ?? 0) - backedUpAt)).toBeLessThan(10_000);
    expect(await admin('SELECT 1 FROM ref.restores')).toEqual([]);
  });

  it('API แก้หรือเพิ่มบันทึกการกู้ไม่ได้', async () => {
    await expect(
      queryAs('pos_app', RESTORED, 'INSERT INTO ref.restores (restored_to) VALUES (now())'),
    ).rejects.toThrow('permission denied');
  });

  it('บอกรหัสการกู้ตอนดึงข้อมูลร้าน และเลขของเครื่องใหม่กว่าเซิร์ฟเวอร์ยังได้ cursor_ahead', async () => {
    const { body } = await first.client.get('/v1/sync/pull?from=0');
    const [row] = await restored<{ id: string }>('SELECT id FROM ref.restores');
    expect((body as PullResponse).restoreId).toBe(row?.id);
    expect(await first.client.get(`/v1/sync/pull?from=${cursor}`)).toMatchObject({
      status: 409,
      body: { code: 'cursor_ahead' },
    });
  });

  it('บิลใหม่ไม่ถูกรับหรือกักจนกว่างานที่หายจะกลับมา แล้วทุกอย่างกลับมาเท่าก่อนกู้โดยเจ้าของไม่ต้องกด', async () => {
    const opened = await restored<{ n: number }>(
      'SELECT count(*)::int AS n FROM pos.sync_ops WHERE shop_id = $1',
      [first.shopId],
    );
    const lastOfFirst = sentByFirst.at(-1)?.opId ?? '';
    const lastOfSecond = sentBySecond.at(-1)?.opId ?? '';
    // ไม่ตอบโต๊ะจนกว่างานที่หายจะกลับมา ไม่งั้นโต๊ะที่จ่ายแล้วดูเหมือนยังไม่จ่าย
    const ticketId = sentBySecond[0]?.entityId;
    const claim = { since: 0, staffId: first.staffId, takeOver: null };
    const askTickets = async (lastSaved: string) => [
      await first.client.get(`/v1/tickets?since=0&last_saved_op_id=${lastSaved}`),
      await first.client.post(`/v1/tickets/${ticketId}/claim?last_saved_op_id=${lastSaved}`, claim),
    ];
    const lost = { status: 409, body: { code: 'operations_lost' } };
    expect(await askTickets(lastOfFirst)).toMatchObject([lost, lost]);
    expect((await first.client.get('/v1/tickets?since=0')).status).toBe(200);
    const reply = await pushAfter(first, [sale(first)], lastOfFirst);
    expect(reply.results).toEqual([]);
    const missing = reply.missing ?? [];
    expect(missing).toEqual([{ from: sentByFirst[0]?.seq, to: null }]);
    expect(sentByFirst.every(({ seq }) => inRange(missing, seq))).toBe(true);
    // ถามซ้ำได้คำตอบเดิม เพราะแอปอาจปิดก่อนจดคำตอบ
    expect((await pushAfter(first, [], lastOfFirst)).missing).toEqual(missing);
    expect(
      await restored('SELECT count(*)::int AS n FROM pos.sync_ops WHERE shop_id = $1', [
        first.shopId,
      ]),
    ).toEqual(opened);
    expect(current.log.join('')).toContain('saved operations are missing');

    // เครื่องที่คืนเงินส่งก่อน ใบคืนและการนับสต๊อกจึงมาถึงก่อนบิล
    expect((await pushAfter(second, [], lastOfSecond)).missing).toEqual([
      { from: sentBySecond[0]?.seq, to: null },
    ]);
    const [ordered, refund, count] = sentBySecond as [Send, Send, Send];
    expect((await send(second, [refund, count])).results).toMatchObject([
      { status: 'quarantined', errorCode: 'missing_reference' },
      { status: 'applied' },
    ]);
    expect(statuses(await send(first, sentByFirst))).toEqual(sentByFirst.map(() => 'applied'));
    expect(statuses(await send(second, [ordered]))).toEqual(['applied']);

    expect((await first.owner.get('/v1/sync/quarantine')).body.items).toEqual([]);
    const rebuilt = await salesOf(first);
    // ยอดเท่าเดิมทุกช่อง ต่างแค่สินค้าที่สร้างคืนใช้ชื่อในบิลและไม่มีต้นทุน กำไรของมันจึงไม่ถูกนับ
    const fromBill = report.topProducts.map((product) =>
      product.productId === newProductId ? { ...product, name: 'ชื่อตอนขาย' } : product,
    );
    const sold = report.topProducts.find(({ productId }) => productId === newProductId);
    const soldTotal = sold?.totalSatang ?? 0;
    // ต้นทุนเดิม 20 บาทต่อชิ้น ขายไป 3.255 ชิ้น
    const soldProfit = soldTotal - 6510;
    expect(rebuilt).toEqual({
      ...report,
      readAt: rebuilt.readAt,
      grossProfitSatang: (report.grossProfitSatang ?? 0) - soldProfit,
      topProducts: fromBill,
      uncosted: { productCount: 1, totalSatang: soldTotal },
    });
    expect(await stockOf(first)).toEqual(
      stock.filter(({ productId }) => productId !== newProductId),
    );
    expect(statuses(await send(first, sentByFirst))).toEqual(sentByFirst.map(() => 'duplicate'));
    expect(statuses(await send(second, sentBySecond))).toEqual(sentBySecond.map(() => 'duplicate'));
    expect(await salesOf(first)).toEqual({ ...rebuilt, readAt: expect.any(String) });
    expect((await pushAfter(first, [], lastOfFirst)).missing).toBeUndefined();
    expect(await askTickets(lastOfFirst)).toMatchObject([
      { status: 200, body: { tickets: [] } },
      { status: 200, body: { isClaimed: false } },
    ]);
    // งานของอีกเครื่องไม่นับว่าเป็นของเครื่องนี้
    expect(await askTickets(lastOfSecond)).toMatchObject([lost, lost]);

    const { body } = await first.owner.get(`/v1/audit-logs?from=${bangkokDate(now())}`);
    const entries = (body as AuditPage).entries;
    expect(entries.find(({ action }) => action === 'quarantine.retry')).toMatchObject({
      actor: null,
      after: { automatic: true, result: 'applied' },
    });
  });

  it('สินค้าที่เพิ่มหลังเวลาสำรองถูกสร้างคืนเป็นเลิกขายจากบิล ครั้งเดียว', async () => {
    const bill = sentByFirst[4]?.payload as OrderCreate | undefined;
    const price = bill?.lines.at(-1)?.unitPriceSatang;
    const products = await restored(
      `SELECT name, price_satang::int AS price, archived_at IS NOT NULL AS archived
       FROM pos.products WHERE id = $1`,
      [newProductId],
    );
    expect(products).toEqual([{ name: 'ชื่อตอนขาย', price, archived: true }]);
    expect(
      await restored(`SELECT after->>'name' AS name FROM pos.audit_logs WHERE entity_id = $1`, [
        newProductId,
      ]),
    ).toEqual([{ name: 'ชื่อตอนขาย' }]);
  });

  it('ชุดเลขที่ออกหลังกู้ไม่ซ้ำกับชุดที่หายไป ร้านที่สมัครหลังกู้เริ่มตามปกติ', async () => {
    const { deviceId } = await helpers.enroll(paired.owner, paired.registerId);
    expect(paired.prefix).toBe('R01A');
    expect(await receiptPrefix(deviceId)).toBe('R01F');
    const shop = await helpers.openShop();
    const added = await helpers.enroll(shop.owner, shop.registerId);
    expect(await receiptPrefix(added.deviceId)).toBe('R01A');
  });

  it('ร้านที่สมัครหลังกู้ไม่สร้างสินค้าคืน', async () => {
    const till = await openRestoredTill();
    const { results } = await send(till, [soldFrom(sale(till), randomUUID())]);
    expect(results).toMatchObject([{ status: 'quarantined', errorCode: 'missing_reference' }]);
  });

  it('กู้จากไฟล์เดิมอีกครั้ง ชุดเลขไม่ซ้ำกับที่ออกหลังกู้ครั้งแรก', async () => {
    const mark = (restoreNo: string) =>
      script('mark-restored', RESTORED, restoreNo, new Date(backedUpAt).toISOString());
    await expect(mark('1')).rejects.toThrow('ยังไม่ได้บันทึกการกู้');
    await expect(script('restore', RESTORED, DUMP)).rejects.toThrow('ต้องระบุครั้งที่กู้');
    await expect(script('restore', RESTORED, DUMP, 'สอง')).rejects.toThrow('จำนวนเต็ม');

    await restore('2');
    // บันทึกของการกู้ครั้งแรกหายไปกับการกู้ครั้งนี้
    expect(await restored('SELECT restore_no FROM ref.restores')).toEqual([{ restore_no: 2 }]);
    const { deviceId } = await helpers.enroll(paired.owner, paired.registerId);
    expect(await receiptPrefix(deviceId)).toBe('R01K');
    const shop = await helpers.openShop();
    const added = await helpers.enroll(shop.owner, shop.registerId);
    expect(await receiptPrefix(added.deviceId)).toBe('R01A');
  });

  /** `openTill` เตรียมสินค้าผ่านฐานเดิม จึงสร้างเองในฐานที่กู้ */
  async function openRestoredTill(): Promise<Till> {
    const shop = await helpers.openShop();
    const { device: client, deviceId } = await helpers.enroll(shop.owner, shop.registerId);
    const [row] = await restored<{ profile: string; series: string }>(
      `SELECT (SELECT id FROM pos.shop_tax_profiles WHERE shop_id = $1) AS profile,
         (SELECT id FROM pos.doc_series WHERE device_id = $2 AND doc_type = 'receipt') AS series`,
      [shop.shopId, deviceId],
    );
    let seq = 0;
    const till: Till = {
      client,
      deviceId,
      shopId: shop.shopId,
      registerId: shop.registerId,
      staffId: shop.ownerId,
      owner: shop.owner,
      productId: '',
      taxProfileId: row?.profile ?? '',
      seriesId: row?.series ?? '',
      shiftId: randomUUID(),
      nextSeq: () => ++seq,
    };
    await send(till, [shiftOpen(till)]);
    return till;
  }
});

describe('ฐานข้อมูลที่ไม่มีการกู้', () => {
  let main: typeof before;
  beforeAll(() => {
    main = current;
    current = before;
  });
  afterAll(() => {
    current = main;
  });

  it('งานล่าสุดยังอยู่ ส่งต่อได้ตามปกติ และแอปรุ่นก่อนไม่ต้องบอกงานล่าสุด', async () => {
    const till = await openTill();
    const [first, second, third] = [sale(till), sale(till), sale(till)];
    await send(till, [first]);
    const reply = await pushAfter(till, [second], first.opId);
    expect(statuses(reply)).toEqual(['applied']);
    expect(reply.missing).toBeUndefined();
    expect(statuses(await send(till, [third]))).toEqual(['applied']);
    const { body } = await till.client.get('/v1/sync/pull?from=0');
    expect(pullResponseSchema.parse(body).restoreId).toBeNull();
  });

  it('งานเก่าที่เพิ่งผ่านทีหลังหายไป บอกช่องกลางด้วย', async () => {
    const till = await openTill();
    const operations = Array.from({ length: 5 }, () => sale(till));
    await send(
      till,
      operations.filter((_, index) => index !== 1 && index !== 3),
    );
    const [, second, , fourth, last] = operations;
    const { missing } = await pushAfter(till, [], randomUUID());
    expect(missing).toEqual([
      { from: second?.seq, to: second?.seq },
      { from: fourth?.seq, to: fourth?.seq },
      { from: (last?.seq ?? 0) + 1, to: null },
    ]);
  });

  it('งานที่ถูกกักเพราะลำดับชนก็นับว่ามีแล้ว และใช้งานของเครื่องอื่นแทนไม่ได้', async () => {
    const till = await openTill();
    const other = await openTill();
    const used = sale(till);
    const clash = { ...sale(till), seq: used.seq };
    const { results } = await send(till, [used, clash]);
    expect(results[1]).toMatchObject({ errorCode: 'operation_conflict' });
    expect((await pushAfter(till, [], clash.opId)).missing).toBeUndefined();
    expect((await pushAfter(other, [], used.opId)).missing).toBeDefined();
    expect(await count('orders', other.shopId)).toBe(0);
  });

  it('ใบคืนกับบิลที่บันทึกคาบเกี่ยวกันไม่ค้างที่กัก', async () => {
    const till = await ready(await openTill());
    const { body: register } = await till.owner.post('/v1/registers', { name: 'จุดที่สอง' });
    const other = await ready(
      await prepareTill(
        { ...till, phone: '', ownerId: till.staffId, registerId: register.id },
        till.productId,
      ),
    );
    const bill = sale(till);
    const refund = refunding(other, bill, wholeBill(bill));
    // ใบคืนอ่านไม่พบบิลแล้ว แต่ยังกักไม่เสร็จ ระหว่างนั้นบิลบันทึกจนจบ
    const lock = await connect('pos');
    await lock.query('BEGIN; LOCK TABLE pos.sync_quarantine IN SHARE ROW EXCLUSIVE MODE');
    const late = send(other, [refund]);
    await expect
      .poll(() =>
        admin(
          `SELECT 1 FROM pg_locks WHERE NOT granted AND relation = 'pos.sync_quarantine'::regclass`,
        ),
      )
      .toHaveLength(1);
    expect(statuses(await send(till, [bill]))).toEqual(['applied']);
    await lock.query('COMMIT');
    await lock.end();
    await late;
    expect((await till.owner.get('/v1/sync/quarantine')).body.items).toEqual([]);
    expect(await count('refunds', till.shopId)).toBe(1);
  });

  it('รับกะที่มาช้าแล้วบิลที่รออยู่ผ่านตามทันที แม้มีงานที่ไม่มีวันผ่านค้างมาก', async () => {
    const till = await openTill();
    const orphan = sale(till, { shiftId: randomUUID() });
    await send(till, [orphan]);
    await admin(
      `WITH ops AS (
         INSERT INTO pos.sync_ops
           (shop_id, op_id, device_id, device_seq, op_type, payload_hash, status, received_at)
         SELECT o.shop_id, gen_random_uuid(), o.device_id, -n, o.op_type, 'x' || n, o.status,
                o.received_at
         FROM pos.sync_ops o, generate_series(1, 1500) n WHERE o.op_id = $1
         RETURNING shop_id, op_id)
       INSERT INTO pos.sync_quarantine
         (shop_id, op_id, payload, error_code, error_detail, entity_id, occurred_at)
       SELECT ops.shop_id, ops.op_id, q.payload, q.error_code, q.error_detail, ops.op_id,
              q.occurred_at
       FROM ops, pos.sync_quarantine q WHERE q.op_id = $1`,
      [orphan.opId],
    );
    const { body: register } = await till.owner.post('/v1/registers', { name: 'จุดที่สอง' });
    const { device: client, deviceId } = await helpers.enroll(till.owner, register.id);
    const [series] = await admin<{ id: string }>(
      `SELECT id FROM pos.doc_series WHERE device_id = $1 AND doc_type = 'receipt'`,
      [deviceId],
    );
    let seq = 1;
    const late: Till = {
      ...till,
      client,
      deviceId,
      registerId: register.id,
      seriesId: series?.id ?? '',
      shiftId: randomUUID(),
      nextSeq: () => ++seq,
    };
    const bills = [sale(late), sale(late)];
    expect(statuses(await send(late, bills))).toEqual(['quarantined', 'quarantined']);
    const startedAt = Date.now();
    expect(statuses(await send(late, [{ ...shiftOpen(late), seq: 1 }]))).toEqual(['applied']);
    expect(Date.now() - startedAt).toBeLessThan(2000);
    expect(await count('orders', till.shopId)).toBe(2);
  });
});
