import { randomUUID } from 'node:crypto';
import {
  type ClaimResult,
  type OrderCreate,
  type QuarantineDetail,
  type QuarantinePage,
  type TicketChanges,
  type TicketLine,
  unpaidMilli,
} from '@pos/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHelpers, startApp } from './account-client.ts';
import {
  addProduct,
  admin,
  createTills,
  daysFromNow,
  now,
  type Send,
  sale,
  saleCounts,
  send,
  sendOne,
  type Till,
} from './till.ts';

const running = startApp();
const { openShop, enroll } = createHelpers(running);
const { prepareTill } = createTills({ openShop, enroll });
afterAll(running.close);

const APPLIED = { status: 'applied' };
const ALREADY_PAID = { status: 'quarantined', errorCode: 'ticket_already_paid' };

type Table = { id: string; name: string };
type Item = { id: string; qtyMilli: number };

/** ร้านที่มีสองจุดขาย แต่ละจุดมีเครื่องของตัวเอง */
async function openPair() {
  const shop = await openShop();
  const productId = await addProduct(shop.shopId);
  const first = await prepareTill(shop, productId);
  const { status, body } = await shop.owner.post('/v1/registers', { name: 'จุด 2' });
  expect(status, JSON.stringify(body)).toBe(201);
  const second = await prepareTill({ ...shop, registerId: body.id }, productId);
  return { shop, first, second };
}

async function addTable({ owner }: Pick<Till, 'owner'>): Promise<Table> {
  const table = { id: randomUUID(), name: `โต๊ะ ${randomUUID().slice(0, 8)}` };
  const { status } = await owner.post('/v1/tables', { tables: [{ ...table, zone: null }] });
  expect(status).toBe(201);
  return table;
}

const item = (qtyMilli = 1000): Item => ({ id: randomUUID(), qtyMilli });

function order(
  till: Till,
  table: Table,
  items: Item[],
  {
    ticketId = randomUUID(),
    at = now(),
    ...more
  }: { ticketId?: string; at?: string } & Partial<TicketLine> = {},
): Send {
  const line: TicketLine = {
    productId: till.productId,
    name: 'ลาเต้',
    sellBy: 'piece',
    unitName: 'แก้ว',
    modifiers: [{ id: randomUUID(), name: 'ไข่มุก', priceSatang: 1000 }],
    modifiersSatang: 1000,
    unitPriceSatang: 5000,
    taxCategory: 'vat',
    trackStock: true,
    ...more,
  };
  return {
    opId: randomUUID(),
    seq: till.nextSeq(),
    type: 'ticket.order',
    entityId: ticketId,
    occurredAt: at,
    payload: {
      table,
      openedBy: till.staffId,
      openedAt: at,
      orderedBy: till.staffId,
      items: items.map((ordered) => ({ ...ordered, line })),
    },
  };
}

function cancel(till: Till, ticketId: string, items: Item[], at = now()): Send {
  return {
    opId: randomUUID(),
    seq: till.nextSeq(),
    type: 'ticket.cancel',
    entityId: ticketId,
    occurredAt: at,
    payload: {
      tableName: 'โต๊ะ 1',
      cancelledBy: till.staffId,
      reason: 'out_of_stock',
      totalSatang: 6000,
      isWholeTicket: items.length > 1,
      items: items.map(({ id, qtyMilli }) => ({
        id: randomUUID(),
        itemId: id,
        name: 'ลาเต้',
        unitName: 'แก้ว',
        qtyMilli,
      })),
    },
  };
}

type Place = { ticketId: string; from: Table; to: Table; into?: string };

function move(till: Till, { ticketId, from, to, into }: Place, at = now()): Send {
  return {
    opId: randomUUID(),
    seq: till.nextSeq(),
    type: 'ticket.move',
    entityId: ticketId,
    occurredAt: at,
    payload: {
      from,
      to,
      into: into ? { ticketId: into, totalSatang: 12_000 } : null,
      openedBy: till.staffId,
      openedAt: at,
      movedBy: till.staffId,
      totalSatang: 6000,
    },
  };
}

const bill = (till: Till, table: Table, items: Item[], overrides: Partial<OrderCreate> = {}) =>
  sale(
    till,
    {
      channel: 'dine_in',
      queueNo: null,
      table,
      ticketItems: items.map(({ id, qtyMilli }) => ({ itemId: id, qtyMilli })),
      ...overrides,
    },
    {
      lines: items.map(({ qtyMilli }) => ({
        unitPriceSatang: 5000,
        modifiersSatang: 1000,
        qtyMilli,
        taxCategory: 'vat',
      })),
    },
  );

async function changesSince({ client }: Pick<Till, 'client'>, since = 0): Promise<TicketChanges> {
  const { status, body } = await client.copy().get(`/v1/tickets?since=${since}`);
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
}

type View = Record<string, Record<string, number>>;

/** เครื่องที่รับเฉพาะสิ่งที่เปลี่ยน และลบโต๊ะที่จ่ายครบแล้วออกจากเครื่อง */
class Follower {
  private rev = 0;
  private tickets = new Map<string, TicketChanges['tickets'][number]>();
  private items = new Map<string, TicketChanges['items'][number]>();
  private cancels = new Map<string, TicketChanges['cancels'][number]>();
  private settlements = new Map<string, TicketChanges['settlements'][number]>();

  apply(changes: TicketChanges): void {
    this.rev = changes.rev;
    if (changes.isFull) {
      for (const rows of [this.tickets, this.items, this.cancels, this.settlements]) rows.clear();
    }
    for (const row of changes.tickets) this.tickets.set(row.id, row);
    for (const row of changes.items) {
      expect(this.tickets.has(row.ticketId), 'รายการต้องมีบิลของมัน').toBe(true);
      this.items.set(row.id, row);
    }
    for (const row of changes.cancels) this.cancels.set(row.id, row);
    for (const row of changes.settlements) {
      this.settlements.set(`${row.orderId} ${row.itemId}`, row);
    }
    const isClosed = (ticketId: string) => !this.root(ticketId)?.isOpen;
    for (const [id, { ticketId }] of this.items) if (isClosed(ticketId)) this.items.delete(id);
    for (const id of [...this.tickets.keys()].filter(isClosed)) this.tickets.delete(id);
  }

  async poll(till: Till): Promise<View> {
    this.apply(await changesSince(till, this.rev));
    return this.view();
  }

  private root(ticketId: string) {
    const ticket = this.tickets.get(ticketId);
    return ticket?.mergedInto ? this.tickets.get(ticket.mergedInto) : ticket;
  }

  /** จำนวนที่ยังไม่จ่ายของแต่ละรายการ แยกตามบิลหลัก */
  view(): View {
    const sum = (rows: Iterable<{ itemId: string; qtyMilli: number }>, id: string) =>
      [...rows].reduce((total, row) => total + (row.itemId === id ? row.qtyMilli : 0), 0);
    const view: View = {};
    for (const { id, ticketId, qtyMilli } of this.items.values()) {
      const left = unpaidMilli({
        orderedMilli: qtyMilli,
        cancelledMilli: sum(this.cancels.values(), id),
        settledMilli: sum(this.settlements.values(), id),
      });
      const root = this.root(ticketId);
      if (!root) throw new Error('ไม่พบบิลหลัก');
      if (left > 0) view[root.tableId] = { ...view[root.tableId], [id]: left };
    }
    return view;
  }
}

/** สิ่งที่เครื่องซึ่งเพิ่งเปิดเห็น */
async function viewOf(till: Till): Promise<View> {
  const fresh = new Follower();
  return fresh.poll(till);
}
const leftAt = async (till: Till, table: Table) => (await viewOf(till))[table.id] ?? {};

const expectApplied = async (till: Till, ...operations: Send[]) => {
  for (const operation of operations) expect(await sendOne(till, operation)).toMatchObject(APPLIED);
};

const claim = async (
  till: Till,
  ticketId: string,
  takeOver: { deviceId: string; claimedAt: string } | null = null,
): Promise<ClaimResult> => {
  const { status, body } = await till.client
    .copy()
    .post(`/v1/tickets/${ticketId}/claim`, { since: 0, staffId: till.staffId, takeOver });
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
};
/** แอปรุ่นก่อนไม่บอกว่าเลิกการจองครั้งไหน */
const release = (till: Till, ticketId: string, claimedAt?: string) =>
  till.client
    .copy()
    .delete(
      `/v1/tickets/${ticketId}/claim${claimedAt ? `?claimed_at=${encodeURIComponent(claimedAt)}` : ''}`,
    );

const auditOf = (shopId: string, action: string) =>
  admin<{ after: Record<string, unknown>; before: object | null; actor_staff_id: string }>(
    `SELECT before, after, actor_staff_id FROM pos.audit_logs
     WHERE shop_id = $1 AND action = $2 ORDER BY received_at`,
    [shopId, action],
  );

describe('สั่งเข้าโต๊ะเดียวกันจากสองเครื่อง', () => {
  it('100 รอบพร้อมกัน ทุกเครื่องได้ครบ ไม่ซ้ำ และอยู่ในบิลเดียว', async () => {
    const { first, second } = await openPair();
    const table = await addTable(first);
    const rounds = Array.from({ length: 100 }, (_, index) => {
      const till = index % 2 ? first : second;
      const items = [item(), item(2000)];
      return { till, items, operation: order(till, table, items) };
    });
    const results = await Promise.all(rounds.map((round) => sendOne(round.till, round.operation)));
    for (const result of results) expect(result).toMatchObject(APPLIED);
    // ส่งซ้ำเพราะเครื่องไม่ได้คำตอบ
    await Promise.all(rounds.map((round) => sendOne(round.till, round.operation)));

    const expected = Object.fromEntries(
      rounds.flatMap(({ items }) => items.map(({ id, qtyMilli }) => [id, qtyMilli])),
    );
    for (const till of [first, second])
      expect(await viewOf(till)).toEqual({ [table.id]: expected });
    const { tickets, items } = await changesSince(first);
    expect(tickets.filter(({ mergedInto }) => mergedInto === null)).toHaveLength(1);
    expect(items).toHaveLength(200);
  });

  it('โต๊ะว่างที่สองเครื่องเปิดพร้อมกันเป็นบิลเดียว และแต่ละรอบบอกคน จุด และราคาตอนสั่ง', async () => {
    const { first, second } = await openPair();
    const table = await addTable(first);
    const [a, b] = [item(), item()];
    await Promise.all([
      expectApplied(first, order(first, table, [a])),
      expectApplied(second, order(second, table, [b])),
    ]);
    const { tickets, items } = await changesSince(second);
    const root = tickets.find(({ mergedInto }) => mergedInto === null);
    expect(tickets).toHaveLength(2);
    expect(root).toMatchObject({ isOpen: true, tableId: table.id, tableName: table.name });
    expect(tickets.find(({ mergedInto }) => mergedInto !== null)?.mergedInto).toBe(root?.id);
    expect(items.find(({ id }) => id === b.id)).toMatchObject({
      registerName: 'จุด 2',
      orderedBy: second.staffId,
      position: 0,
      line: { name: 'ลาเต้', unitPriceSatang: 5000, modifiers: [{ name: 'ไข่มุก' }] },
    });
  });

  it('นาฬิกาเครื่องผิดก็ยังสั่งและยกเลิกได้ ประวัติใช้เวลาที่ได้รับ', async () => {
    const { shop, first } = await openPair();
    const table = await addTable(first);
    const [ticketId, a, b] = [randomUUID(), item(), item()];
    await expectApplied(
      first,
      order(first, table, [a, b], { ticketId, at: daysFromNow(400) }),
      cancel(first, ticketId, [a], daysFromNow(400)),
    );
    expect(await leftAt(first, table)).toEqual({ [b.id]: 1000 });
    expect(await auditOf(shop.shopId, 'ticket.cancel_item')).toHaveLength(1);
    const [late] = await admin<{ n: number }>(
      `SELECT count(*)::int AS n FROM pos.audit_logs
       WHERE shop_id = $1 AND occurred_at > now() + interval '1 day'`,
      [shop.shopId],
    );
    expect(late?.n).toBe(0);
  });

  it('โต๊ะที่ไม่มีในร้านถูกกัก', async () => {
    const { first } = await openPair();
    expect(
      await sendOne(first, order(first, { id: randomUUID(), name: 'ไม่มี' }, [item()])),
    ).toMatchObject({ status: 'quarantined', errorCode: 'missing_reference' });
    expect(await viewOf(first)).toEqual({});
  });
});

const permutations = <T>(values: T[]): T[][] =>
  values.length === 0
    ? [[]]
    : values.flatMap((value, index) =>
        permutations(values.toSpliced(index, 1)).map((rest) => [value, ...rest]),
      );

describe('งานมาถึงสลับลำดับ', () => {
  it('ทุกลำดับรวมการส่งซ้ำได้ผลเท่ากัน และเครื่องที่รับทีละส่วนเห็นตรงกับเครื่องที่เพิ่งเปิด', async () => {
    const { first, second } = await openPair();
    const follower = new Follower();
    for (const sequence of permutations([0, 1, 2, 3])) {
      const table = await addTable(first);
      const [ticketA, ticketB] = [randomUUID(), randomUUID()];
      const [a, b, c] = [item(3000), item(2000), item()];
      const steps = [
        { till: first, operation: order(first, table, [a], { ticketId: ticketA }) },
        { till: second, operation: order(second, table, [b, c], { ticketId: ticketB }) },
        { till: second, operation: cancel(second, ticketA, [{ ...a, qtyMilli: 1000 }]) },
        { till: first, operation: bill(first, table, [{ ...a, qtyMilli: 2000 }, c]) },
      ];
      for (const index of sequence) {
        const step = steps[index];
        if (!step) throw new Error('ไม่มีขั้นนี้');
        await expectApplied(step.till, step.operation);
        await sendOne(step.till, step.operation);
        const seen = await follower.poll(second);
        expect(seen, `ลำดับ ${sequence}`).toEqual(await viewOf(first));
      }
      expect(await leftAt(first, table), `ลำดับ ${sequence}`).toEqual({ [b.id]: 2000 });
    }
  });

  it('รายการที่มาหลังคิดเงินไม่หายและไม่เข้าบิลเดิม โต๊ะกลับมาเปิดเฉพาะที่ยังไม่จ่าย', async () => {
    const { shop, first, second } = await openPair();
    const table = await addTable(first);
    const follower = new Follower();
    const [ticketId, paid, late] = [randomUUID(), item(), item()];
    await expectApplied(first, order(first, table, [paid], { ticketId }));
    await follower.poll(second);
    await expectApplied(first, bill(first, table, [paid]));
    expect(await follower.poll(second)).toEqual({});
    const before = await saleCounts(shop.shopId);

    await expectApplied(second, order(second, table, [late], { ticketId }));
    expect(await follower.poll(second)).toEqual({ [table.id]: { [late.id]: 1000 } });
    expect(await viewOf(first)).toEqual({ [table.id]: { [late.id]: 1000 } });
    expect(await saleCounts(shop.shopId)).toEqual(before);
  });

  it('ถ้าโต๊ะเปิดบิลใหม่ไปแล้ว รายการที่มาช้าของบิลเก่าและบิลที่รวมไว้เข้าบิลใหม่', async () => {
    const { first, second } = await openPair();
    const table = await addTable(first);
    const follower = new Follower();
    const [oldRoot, oldChild, next] = [randomUUID(), randomUUID(), randomUUID()];
    const [a, b, c, d, e] = [item(), item(), item(), item(), item()];
    await expectApplied(first, order(first, table, [a], { ticketId: oldRoot }));
    await expectApplied(second, order(second, table, [b], { ticketId: oldChild }));
    await expectApplied(first, bill(first, table, [a, b]));
    await follower.poll(first);
    await expectApplied(first, order(first, table, [c], { ticketId: next }));
    await follower.poll(first);
    await expectApplied(second, order(second, table, [d], { ticketId: oldRoot }));
    await follower.poll(first);
    await expectApplied(second, order(second, table, [e], { ticketId: oldChild }));

    const expected = { [table.id]: { [c.id]: 1000, [d.id]: 1000, [e.id]: 1000 } };
    expect(await follower.poll(first)).toEqual(expected);
    expect(await viewOf(first)).toEqual(expected);
    const { tickets } = await changesSince(first);
    for (const { id, mergedInto } of tickets) expect(mergedInto).toBe(id === next ? null : next);
  });
});

describe('ยกเลิก', () => {
  it('สองเครื่องยกเลิกรายการเดียวกัน จำนวนไม่ติดลบ และประวัติมีทั้งสองครั้ง', async () => {
    const { shop, first, second } = await openPair();
    const table = await addTable(first);
    const [ticketId, a, b] = [randomUUID(), item(), item()];
    await expectApplied(first, order(first, table, [a, b], { ticketId }));
    await Promise.all([
      expectApplied(first, cancel(first, ticketId, [a])),
      expectApplied(second, cancel(second, ticketId, [a])),
    ]);
    expect(await leftAt(first, table)).toEqual({ [b.id]: 1000 });
    const entries = await auditOf(shop.shopId, 'ticket.cancel_item');
    // ทำพร้อมกัน จึงไม่รู้ว่าเครื่องไหนได้ทำก่อน
    const late = entries.filter(({ after }) => after.already_done === 'cancelled');
    expect([entries.length, late.length]).toEqual([2, 1]);
    expect(entries.find((entry) => !late.includes(entry))?.after).toEqual({
      table_name: 'โต๊ะ 1',
      reason: 'out_of_stock',
      total_satang: 6000,
      item_name: 'ลาเต้',
      unit_name: 'แก้ว',
      qty_milli: 1000,
    });
  });

  it('ยกเลิกหลังอีกเครื่องคิดเงินแล้ว บิลไม่เปลี่ยน และประวัติบอกไว้', async () => {
    const { shop, first, second } = await openPair();
    const table = await addTable(first);
    const [ticketId, a, b] = [randomUUID(), item(), item()];
    await expectApplied(first, order(first, table, [a, b], { ticketId }));
    await expectApplied(first, bill(first, table, [a, b]));
    const before = await saleCounts(shop.shopId);
    await expectApplied(second, cancel(second, ticketId, [a, b]));
    expect(await saleCounts(shop.shopId)).toEqual(before);
    expect(await viewOf(first)).toEqual({});
    expect(await auditOf(shop.shopId, 'ticket.cancel')).toMatchObject([
      { after: { item_count: 2, already_done: 'paid' } },
    ]);
  });
});

describe('ย้ายและรวมโต๊ะ', () => {
  /** สองโต๊ะที่มีลูกค้า และโต๊ะว่างหนึ่งโต๊ะ */
  async function openTables() {
    const pair = await openPair();
    const { first } = pair;
    const [a, b, free] = [await addTable(first), await addTable(first), await addTable(first)];
    const [ticketA, ticketB, itemA, itemB] = [randomUUID(), randomUUID(), item(2000), item()];
    await expectApplied(first, order(first, a, [itemA], { ticketId: ticketA }));
    await expectApplied(first, order(first, b, [itemB], { ticketId: ticketB }));
    const inA = { [itemA.id]: 2000 };
    const inB = { [itemB.id]: 1000 };
    return { ...pair, a, b, free, ticketA, ticketB, itemA, itemB, inA, inB };
  }
  const skippedOf = async (shopId: string, action: string) =>
    (await auditOf(shopId, action)).map(({ after }) => after.skipped);

  it('ย้ายไปโต๊ะว่าง รายการตามไปครบ โต๊ะเดิมรับลูกค้าใหม่ได้ และรายการที่สั่งช้าตามบิลไป', async () => {
    const { shop, first, second, a, b, free, ticketA, itemA, inA, inB } = await openTables();
    const follower = new Follower();
    await follower.poll(second);
    await expectApplied(first, cancel(first, ticketA, [{ ...itemA, qtyMilli: 1000 }]));
    const operation = move(second, { ticketId: ticketA, from: a, to: free });
    await expectApplied(second, operation);
    await sendOne(second, operation);
    const left = { [itemA.id]: 1000 };
    expect(await follower.poll(second)).toEqual({ [free.id]: left, [b.id]: inB });
    expect(inA).not.toEqual(left);

    const [newcomer, late] = [item(), item()];
    await expectApplied(first, order(first, a, [newcomer]));
    await expectApplied(first, order(first, a, [late], { ticketId: ticketA }));
    expect(await follower.poll(second)).toEqual({
      [a.id]: { [newcomer.id]: 1000 },
      [b.id]: inB,
      [free.id]: { ...left, [late.id]: 1000 },
    });
    expect(await viewOf(first)).toEqual(follower.view());
    const { tickets, items } = await changesSince(first);
    expect(tickets.find(({ id }) => id === ticketA)?.tableName).toBe(free.name);
    expect(items.find(({ id }) => id === late.id)?.tableName).toBe(a.name);
    expect(await auditOf(shop.shopId, 'ticket.move')).toEqual([
      {
        before: { table_name: a.name },
        after: { table_name: free.name, total_satang: 6000 },
        actor_staff_id: second.staffId,
      },
    ]);
  });

  it('รวมโต๊ะแล้วคิดเงินบิลเดียว โต๊ะเดิมว่างและลูกค้าใหม่ไม่ปนกัน', async () => {
    const { shop, first, second, a, b, ticketA, ticketB, itemA, itemB, inA, inB } =
      await openTables();
    const child = item();
    await expectApplied(second, order(second, a, [child]));
    const follower = new Follower();
    await follower.poll(second);
    await expectApplied(first, move(first, { ticketId: ticketA, from: a, to: b, into: ticketB }));
    const merged = { [b.id]: { ...inA, ...inB, [child.id]: 1000 } };
    expect(await follower.poll(second)).toEqual(merged);
    expect(await viewOf(first)).toEqual(merged);
    const { tickets } = await changesSince(first);
    for (const { id, mergedInto } of tickets) {
      expect(mergedInto).toBe(id === ticketB ? null : ticketB);
    }
    const newcomer = item();
    await expectApplied(second, order(second, a, [newcomer]));
    await expectApplied(first, bill(first, b, [itemA, itemB, child]));
    expect(await follower.poll(second)).toEqual({ [a.id]: { [newcomer.id]: 1000 } });
    expect(await auditOf(shop.shopId, 'ticket.merge')).toMatchObject([
      { after: { table_name: b.name, total_satang: 6000, into_total_satang: 12_000 } },
    ]);
  });

  it('สองเครื่องย้ายโต๊ะเดียวกันไปคนละที่ ที่ถึงก่อนมีผล และประวัติมีทั้งสองครั้ง', async () => {
    const { shop, first, second, a, free, ticketA, inA } = await openTables();
    const other = await addTable(first);
    const { rev } = await changesSince(first);
    await Promise.all([
      expectApplied(first, move(first, { ticketId: ticketA, from: a, to: free })),
      expectApplied(second, move(second, { ticketId: ticketA, from: a, to: other })),
    ]);
    const view = await viewOf(first);
    expect(view[a.id]).toBeUndefined();
    expect([view[free.id], view[other.id]].filter(Boolean)).toEqual([inA]);
    expect((await skippedOf(shop.shopId, 'ticket.move')).sort()).toEqual(['moved', undefined]);
    const { tickets } = await changesSince(second, rev);
    expect(tickets.map(({ id }) => id)).toEqual([ticketA]);
  });

  it('สลับกันรวมสองโต๊ะพร้อมกัน เหลือบิลหลักบิลเดียว', async () => {
    const { first, second, a, b, ticketA, ticketB, inA, inB } = await openTables();
    await Promise.all([
      expectApplied(first, move(first, { ticketId: ticketA, from: a, to: b, into: ticketB })),
      expectApplied(second, move(second, { ticketId: ticketB, from: b, to: a, into: ticketA })),
    ]);
    expect(Object.values(await viewOf(first))).toEqual([{ ...inA, ...inB }]);
  });

  it('รวมตามบิลที่เห็นแม้ย้ายโต๊ะไปแล้ว ถ้าจ่ายไปแล้วจึงไปอยู่ที่โต๊ะนั้น', async () => {
    const { first, second, a, b, free, ticketA, ticketB, itemB, inA, inB } = await openTables();
    await expectApplied(first, move(first, { ticketId: ticketB, from: b, to: free }));
    await expectApplied(second, move(second, { ticketId: ticketA, from: a, to: b, into: ticketB }));
    expect(await viewOf(first)).toEqual({ [free.id]: { ...inA, ...inB } });

    const next = await openTables();
    await expectApplied(next.first, bill(next.first, next.b, [next.itemB]));
    await expectApplied(
      next.first,
      move(next.first, { ticketId: next.ticketA, from: next.a, to: next.b, into: next.ticketB }),
    );
    expect(await viewOf(next.first)).toEqual({ [next.b.id]: next.inA });
    expect(itemB.id).not.toBe(next.itemB.id);
  });

  it('โต๊ะที่เครื่องอื่นกำลังคิดเงินย้ายหรือรวมเข้าไม่ได้ จ่ายครบแล้วก็ย้ายไม่มีผล', async () => {
    const { shop, first, second, a, b, free, ticketA, ticketB, itemA, inA, inB } =
      await openTables();
    await claim(first, ticketA);
    await expectApplied(second, move(second, { ticketId: ticketA, from: a, to: free }));
    await expectApplied(second, move(second, { ticketId: ticketB, from: b, to: a, into: ticketA }));
    expect(await viewOf(second)).toEqual({ [a.id]: inA, [b.id]: inB });
    expect((await claim(second, ticketA)).isClaimed).toBe(false);
    await expectApplied(first, bill(first, a, [itemA]));
    await expectApplied(second, move(second, { ticketId: ticketA, from: a, to: free }));
    expect(await viewOf(second)).toEqual({ [b.id]: inB });
    expect(await skippedOf(shop.shopId, 'ticket.move')).toEqual(['paying', 'paid']);
    expect(await skippedOf(shop.shopId, 'ticket.merge')).toEqual(['paying']);
    // เครื่องที่จองเองรวมได้ และการจองหมดไป
    await claim(second, ticketB);
    const c = item();
    await expectApplied(first, order(first, free, [c], { ticketId: ticketA }));
    await expectApplied(second, move(second, { ticketId: ticketB, from: b, to: a, into: ticketA }));
    expect(await viewOf(first)).toEqual({ [a.id]: { ...inB, [c.id]: 1000 } });
    expect((await claim(first, ticketB)).isClaimed).toBe(true);
  });

  it('งานสั่ง ยกเลิก ย้าย และบิลที่แยกสองใบ มาลำดับใดก็ได้รายการที่เหลือเท่ากัน', async () => {
    const { first, second } = await openPair();
    const [from, to] = [await addTable(first), await addTable(first)];
    const follower = new Follower();
    for (const sequence of permutations([0, 1, 2, 3, 4])) {
      const [ticketId, a, b] = [randomUUID(), item(4000), item()];
      const part = (till: Till, qtyMilli: number) =>
        bill(till, to, [{ ...a, qtyMilli }], {
          ticketItems: [{ itemId: a.id, qtyMilli, orderedMilli: 4000 }],
        });
      const steps = [
        { till: first, operation: order(first, from, [a, b], { ticketId }) },
        { till: second, operation: cancel(second, ticketId, [{ ...a, qtyMilli: 1000 }]) },
        { till: first, operation: move(first, { ticketId, from, to }) },
        { till: first, operation: part(first, 1000) },
        { till: second, operation: part(second, 1000) },
      ];
      for (const index of sequence) {
        const step = steps[index];
        if (!step) throw new Error('ไม่มีขั้นนี้');
        await expectApplied(step.till, step.operation);
        await sendOne(step.till, step.operation);
      }
      const seen = await follower.poll(second);
      expect(seen, `ลำดับ ${sequence}`).toEqual({
        [to.id]: { [a.id]: 1000, [b.id]: 1000 },
      });
      // เก็บโต๊ะให้ว่างก่อนลำดับถัดไป
      await expectApplied(first, bill(first, to, [{ ...a, qtyMilli: 1000 }, b]));
      expect(await follower.poll(second)).toEqual({});
    }
    expect(await viewOf(first)).toEqual({});
  });

  it('นาฬิกาผิดก็ย้ายได้ แต่โต๊ะของอีกร้าน โต๊ะเดิม และคนที่ไม่มีในร้านถูกกัก', async () => {
    const { first, a, b, free, ticketA, inA, inB } = await openTables();
    const other = await openTables();
    const place = { ticketId: ticketA, from: a, to: free };
    const quarantined = (errorCode: string) => ({ status: 'quarantined', errorCode });
    for (const [wrong, reason] of [
      [move(first, { ...place, to: other.free }), 'missing_reference'],
      [move(first, { ...place, to: a }), 'invalid_payload'],
      [move({ ...first, staffId: randomUUID() }, place), 'missing_reference'],
    ] as const) {
      expect(await sendOne(first, wrong)).toMatchObject(quarantined(reason));
    }
    // รหัสบิลของอีกร้านไม่มีความหมายในร้านนี้
    const theirs = { ticketId: other.ticketA, from: a, to: free, into: other.ticketB };
    await expectApplied(first, move(first, theirs));
    expect(await viewOf(other.first)).toEqual({
      [other.a.id]: other.inA,
      [other.b.id]: other.inB,
    });
    expect(await viewOf(first)).toEqual({ [a.id]: inA, [b.id]: inB });
    await expectApplied(first, move(first, place, daysFromNow(400)));
    expect(await viewOf(first)).toEqual({ [free.id]: inA, [b.id]: inB });
  });
});

describe('จองคิดเงิน', () => {
  async function openTicket() {
    const pair = await openPair();
    const table = await addTable(pair.first);
    const [ticketId, a] = [randomUUID(), item(2000)];
    await expectApplied(pair.first, order(pair.first, table, [a], { ticketId }));
    return { ...pair, table, ticketId, a };
  }

  it('กดพร้อมกันเข้าได้เครื่องเดียว อีกเครื่องเห็นว่าใครที่จุดไหน', async () => {
    const { first, second, ticketId } = await openTicket();
    const tills = [first, second];
    const results = await Promise.all(tills.map((till) => claim(till, ticketId)));
    expect(results.map(({ isClaimed }) => isClaimed).sort()).toEqual([false, true]);
    const winner = tills[results.findIndex(({ isClaimed }) => isClaimed)];
    const loser = results.find(({ isClaimed }) => !isClaimed);
    expect(loser?.changes.tickets[0]?.claim).toMatchObject({
      deviceId: winner?.deviceId,
      staffName: 'เจ้าของสมมติ',
      registerName: winner === second ? 'จุด 2' : expect.any(String),
    });
    expect(loser?.changes.items).toHaveLength(1);
  });

  it('เครื่องเดิมจองซ้ำได้ เลิกจองได้เฉพาะเครื่องที่จอง และเลิกซ้ำได้', async () => {
    const { first, second, ticketId } = await openTicket();
    expect((await claim(first, ticketId)).isClaimed).toBe(true);
    expect((await claim(first, ticketId)).isClaimed).toBe(true);
    expect((await release(second, ticketId)).body).toEqual({ isReleased: false });
    expect((await claim(second, ticketId)).isClaimed).toBe(false);
    expect((await release(first, ticketId)).body).toEqual({ isReleased: true });
    expect((await release(first, ticketId)).body).toEqual({ isReleased: false });
    expect((await claim(second, ticketId)).isClaimed).toBe(true);
  });

  it('คำขอเลิกจองที่มาช้าไม่เลิกการจองครั้งใหม่ของเครื่องเดิม', async () => {
    const { first, second, ticketId } = await openTicket();
    const claimedAt = async () => {
      const { changes } = await claim(first, ticketId);
      return changes.tickets[0]?.claim?.claimedAt;
    };
    const old = await claimedAt();
    const latest = await claimedAt();
    expect(latest).not.toBe(old);
    expect((await release(first, ticketId, old)).body).toEqual({ isReleased: false });
    expect((await claim(second, ticketId)).isClaimed).toBe(false);
    expect((await release(first, ticketId, latest)).body).toEqual({ isReleased: true });
    expect((await claim(second, ticketId)).isClaimed).toBe(true);
    expect((await release(second, ticketId, 'เมื่อกี้')).status).toBe(400);
  });

  it('คิดเงินแทนได้เฉพาะเมื่อการจองยังเป็นอันที่เห็น และลงประวัติ', async () => {
    const { shop, first, second, ticketId } = await openTicket();
    await claim(first, ticketId);
    const seen = (await claim(second, ticketId)).changes.tickets[0]?.claim;
    if (!seen) throw new Error('ไม่เห็นการจอง');
    const { deviceId, claimedAt } = seen;
    const stale = { deviceId, claimedAt: daysFromNow(-1) };
    expect((await claim(second, ticketId, stale)).isClaimed).toBe(false);
    const { isClaimed, changes } = await claim(second, ticketId, { deviceId, claimedAt });
    expect(isClaimed).toBe(true);
    expect(changes.tickets[0]?.claim?.deviceId).toBe(second.deviceId);
    expect((await claim(first, ticketId)).isClaimed).toBe(false);
    expect(await auditOf(shop.shopId, 'ticket.take_over')).toMatchObject([
      { before: { staff_name: 'เจ้าของสมมติ' }, actor_staff_id: second.staffId },
    ]);
  });

  it('จองบิลที่ถูกรวมคือจองทั้งโต๊ะ ปิดบิลแล้วการจองหมดไป แม้มีรายการมาเพิ่ม', async () => {
    const { first, second, table, ticketId, a } = await openTicket();
    const [child, b] = [randomUUID(), item()];
    await expectApplied(second, order(second, table, [b], { ticketId: child }));
    expect((await claim(second, child)).isClaimed).toBe(true);
    expect((await claim(first, ticketId)).isClaimed).toBe(false);
    await expectApplied(second, bill(second, table, [a]));
    expect(await leftAt(first, table)).toEqual({ [b.id]: 1000 });
    expect((await claim(first, ticketId)).isClaimed).toBe(true);
    await expectApplied(first, bill(first, table, [b]));
    // โต๊ะว่างแล้วจองไม่ได้
    expect(await claim(second, ticketId)).toMatchObject({
      isClaimed: false,
      changes: { tickets: [] },
    });
  });

  it('บิลที่ไม่มีและคนที่ไม่มีในร้านจองไม่ได้', async () => {
    const { first, ticketId } = await openTicket();
    const post = (id: string, staffId: string) =>
      first.client.post(`/v1/tickets/${id}/claim`, { since: 0, staffId, takeOver: null });
    expect(await post(randomUUID(), first.staffId)).toMatchObject({
      status: 404,
      body: { code: 'ticket_not_found' },
    });
    expect(await post(ticketId, randomUUID())).toMatchObject({
      status: 404,
      body: { code: 'staff_not_found' },
    });
  });
});

describe('คิดเงินซ้ำ', () => {
  it('บิลที่มาทีหลังถูกกักพร้อมเลขบิลแรก ยังไม่นับยอด และเจ้าของกดรับได้', async () => {
    const { shop, first, second } = await openPair();
    const table = await addTable(first);
    const [a, b] = [item(), item()];
    await expectApplied(first, order(first, table, [a, b]));
    const bills = [bill(first, table, [a, b]), bill(second, table, [a, b])];
    const [one, two] = bills;
    if (!one || !two) throw new Error('ไม่มีบิล');
    const results = await Promise.all([sendOne(first, one), sendOne(second, two)]);
    expect(results.map((result) => result?.status).sort()).toEqual(['applied', 'quarantined']);
    const isFirstPaid = results[0]?.status === 'applied';
    expect(results[isFirstPaid ? 1 : 0]).toMatchObject(ALREADY_PAID);
    expect((await saleCounts(shop.shopId))[0]).toBe(1);

    const [held, paid, payer] = isFirstPaid ? [two, one, first] : [one, two, second];
    const { body: page } = await shop.owner.get('/v1/sync/quarantine');
    expect((page as QuarantinePage).items).toMatchObject([
      { id: held.opId, totalSatang: held.payload.totalSatang },
    ]);
    const [series] = await admin<{ prefix: string }>(
      'SELECT prefix FROM pos.doc_series WHERE id = $1',
      [payer.seriesId],
    );
    const { body: detail } = await shop.owner.get(`/v1/sync/quarantine/${held.opId}`);
    expect((detail as QuarantineDetail).item.errorDetail).toBe(
      `${series?.prefix}-${String(paid.payload.document.docNo).padStart(6, '0')}`,
    );
    const accepted = await shop.owner.post(`/v1/sync/quarantine/${held.opId}/resolve`, {
      action: 'accept',
      errorCode: 'ticket_already_paid',
    });
    expect(accepted, JSON.stringify(accepted.body)).toMatchObject({ status: 200 });
    expect((await saleCounts(shop.shopId))[0]).toBe(2);
    expect(await viewOf(first)).toEqual({});
  });

  it('ของเหมือนกันจากคนละรอบ แยกจ่ายจากรอบเดียวกันได้จนครบที่สั่ง เกินจากนั้นถูกกัก', async () => {
    const { first, second } = await openPair();
    const [table, joined] = [await addTable(first), await addTable(first)];
    const [ticketId, into] = [randomUUID(), randomUUID()];
    const same = { modifiers: [{ id: randomUUID(), name: 'ไข่มุก', priceSatang: 1000 }] };
    // ต่างแค่ชื่อตัวเลือก จึงใช้แทนกันไม่ได้
    const unlike = { modifiers: [{ id: randomUUID(), name: 'เยลลี่', priceSatang: 1000 }] };
    const [a, b, c, d] = [item(2000), item(), item(), item()];
    await expectApplied(first, order(first, table, [a], { ticketId, ...same }));
    await expectApplied(second, order(second, table, [b], { ticketId, ...same }));
    await expectApplied(first, order(first, table, [c], { ticketId, ...unlike }));
    await expectApplied(second, order(second, joined, [d], { ticketId: into, ...same }));
    await expectApplied(first, move(first, { ticketId, from: table, to: joined, into }));
    const follower = new Follower();
    await follower.poll(first);

    const part = (qtyMilli: number) => [{ ...a, qtyMilli }];
    await expectApplied(first, bill(first, joined, part(1000)));
    // เหลือรอบแรก 1 ที่เกินไปนับกับรอบที่เหมือนกัน
    await expectApplied(second, bill(second, joined, part(2000)));
    const seen = await follower.poll(first);
    expect(Object.values(seen[joined.id] ?? {}).sort()).toEqual([1000, 1000]);
    expect(seen).toEqual(await viewOf(second));
    expect(seen[joined.id]).toHaveProperty(c.id);
    // เหมือนกันเหลือ 1 แต่บิลนี้ต้องใช้ 2 จึงไม่รับบางส่วน
    expect(await sendOne(second, bill(second, joined, part(2000)))).toMatchObject(ALREADY_PAID);
    expect(await follower.poll(first)).toEqual(seen);
    await expectApplied(second, bill(second, joined, part(1000)));
    expect(await sendOne(first, bill(first, joined, part(1000)))).toMatchObject(ALREADY_PAID);
    await expectApplied(first, bill(first, joined, [c]));
    expect(await follower.poll(second)).toEqual({});
  });

  it('บิลซ้ำไม่ใช้ของที่สั่งหลังบิลนั้นปิด แม้รอบที่มาช้ารวมบิลเก่าเข้ากับลูกค้าชุดใหม่', async () => {
    const { first, second } = await openPair();
    const table = await addTable(first);
    const ticketId = randomUUID();
    const same = { modifiers: [{ id: randomUUID(), name: 'ไข่มุก', priceSatang: 1000 }] };
    const [old, late, fresh] = [item(), item(), item()];
    await expectApplied(first, order(first, table, [old], { ticketId, ...same }));
    // เครื่องที่สองทำตอนไม่มีเน็ต แล้วส่งมาหลังลูกค้าชุดใหม่สั่ง
    const lateOrder = order(second, table, [late], { ticketId, name: 'กาแฟ' });
    const duplicate = bill(second, table, [old, late]);
    await expectApplied(first, bill(first, table, [old]));
    await expectApplied(first, order(first, table, [fresh], same));

    await expectApplied(second, lateOrder);
    expect(await sendOne(second, duplicate)).toMatchObject(ALREADY_PAID);
    expect(await leftAt(first, table)).toEqual({ [late.id]: 1000, [fresh.id]: 1000 });
  });

  it('บิลที่มีชิ้นที่เหมือนกันอยู่แล้วไม่นับชิ้นนั้นซ้ำ และของที่ยกเลิกหรือของชั่งใช้แทนไม่ได้', async () => {
    const { first, second } = await openPair();
    const table = await addTable(first);
    const ticketId = randomUUID();
    const same = { modifiers: [{ id: randomUUID(), name: 'ไข่มุก', priceSatang: 1000 }] };
    const [a, b, c] = [item(), item(), item()];
    await expectApplied(first, order(first, table, [a, b, c], { ticketId, ...same }));
    await expectApplied(first, cancel(first, ticketId, [c]));
    await expectApplied(first, bill(first, table, [a]));
    expect(await sendOne(second, bill(second, table, [a, b]))).toMatchObject(ALREADY_PAID);
    await expectApplied(second, bill(second, table, [a]));
    expect(await viewOf(first)).toEqual({});

    const [heavy, light] = [item(500), item(500)];
    const weighed = { ...same, sellBy: 'weight', unitName: 'กก.' } as const;
    await expectApplied(first, order(first, table, [heavy, light], weighed));
    await expectApplied(first, bill(first, table, [heavy]));
    expect(await sendOne(second, bill(second, table, [heavy]))).toMatchObject(ALREADY_PAID);
    expect(await leftAt(first, table)).toEqual({ [light.id]: 500 });
  });

  it('แยกจ่ายรายการเดียวจนครบจำนวนได้ เกินจากนั้นถูกกัก', async () => {
    const { first, second } = await openPair();
    const table = await addTable(first);
    const a = item(3000);
    const part = (qtyMilli: number) => [{ ...a, qtyMilli }];
    await expectApplied(first, order(first, table, [a]));
    expect(await sendOne(first, bill(first, table, part(4000)))).toMatchObject({
      status: 'quarantined',
      errorCode: 'amount_mismatch',
    });
    await expectApplied(first, bill(first, table, part(1000)));
    expect(await sendOne(second, bill(second, table, part(3000)))).toMatchObject(ALREADY_PAID);
    await expectApplied(second, bill(second, table, part(2000)));
    expect(await viewOf(first)).toEqual({});
  });

  it('รายการที่ยังมาไม่ถึงไม่กักบิลแรก แต่บิลที่สองของรายการเดียวกันถูกกัก', async () => {
    const { first, second } = await openPair();
    const table = await addTable(first);
    const a = item();
    await expectApplied(first, bill(first, table, [a]));
    expect(await sendOne(second, bill(second, table, [a]))).toMatchObject(ALREADY_PAID);
    await expectApplied(second, order(second, table, [a]));
    expect(await viewOf(first)).toEqual({});
  });

  it('บิลที่แยกจากรายการเดียวมาก่อนงานสั่งผ่านทุกใบ เกินที่สั่งถูกกัก', async () => {
    const { first, second } = await openPair();
    const table = await addTable(first);
    const a = item(3000);
    const part = (till: Till, qtyMilli: number) =>
      bill(till, table, [{ ...a, qtyMilli }], {
        ticketItems: [{ itemId: a.id, qtyMilli, orderedMilli: 3000 }],
      });
    await expectApplied(first, part(first, 1000));
    await expectApplied(second, part(second, 1000));
    expect(await sendOne(second, part(second, 2000))).toMatchObject(ALREADY_PAID);
    await expectApplied(first, order(first, table, [a]));
    expect(await leftAt(first, table)).toEqual({ [a.id]: 1000 });
    // เมื่อรู้จักรายการแล้วใช้จำนวนที่เซิร์ฟเวอร์มี ไม่ใช้ที่บิลบอก
    const more = [{ itemId: a.id, qtyMilli: 2000, orderedMilli: 9000 }];
    expect(
      await sendOne(second, bill(second, table, [{ ...a, qtyMilli: 2000 }], { ticketItems: more })),
    ).toMatchObject(ALREADY_PAID);
    await expectApplied(first, part(first, 1000));
    expect(await viewOf(first)).toEqual({});
  });

  it('คิดเงินเกินที่สั่งก่อนงานสั่งมาถึง ลงประวัติครั้งเดียวพร้อมเลขบิล แม้ส่งซ้ำ', async () => {
    const { shop, first, second } = await openPair();
    const table = await addTable(first);
    const [over, exact] = [item(), item(2000)];
    const part = (till: Till, { id }: Item) =>
      bill(till, table, [{ id, qtyMilli: 1000 }], {
        ticketItems: [{ itemId: id, qtyMilli: 1000, orderedMilli: 5000 }],
      });
    const bills = [part(first, over), part(second, over)];
    await expectApplied(first, bills[0] as Send, part(first, exact));
    await expectApplied(second, bills[1] as Send, part(second, exact));
    expect(await auditOf(shop.shopId, 'ticket.overcharge')).toEqual([]);

    const ordered = order(first, table, [exact, over]);
    await expectApplied(first, ordered);
    await sendOne(first, ordered);
    const receiptNos = await admin<{ no: string }>(
      `SELECT s.prefix || '-' || lpad(d.doc_no::text, 6, '0') AS no
       FROM pos.documents d JOIN pos.doc_series s ON s.shop_id = d.shop_id AND s.id = d.series_id
       WHERE d.shop_id = $1 AND d.order_id = ANY ($2::uuid[])`,
      [shop.shopId, bills.map((sent) => sent?.entityId)],
    );
    const entries = await auditOf(shop.shopId, 'ticket.overcharge');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actor_staff_id: second.staffId,
      after: {
        table_name: table.name,
        item_name: 'ลาเต้',
        unit_name: 'แก้ว',
        ordered_milli: 1000,
        paid_milli: 2000,
      },
    });
    expect([entries[0]?.after.receipt_nos].flat().sort()).toEqual(
      receiptNos.map(({ no }) => no).sort(),
    );
    expect(await viewOf(first)).toEqual({});
  });

  it('แยกบิล ยกเลิก ย้าย และรวมโต๊ะตามปกติไม่ลงประวัติว่าคิดเงินเกิน', async () => {
    const { shop, first, second } = await openPair();
    const [from, to] = [await addTable(first), await addTable(first)];
    const [a, b, late] = [item(2000), item(), item(2000)];
    const [ordered, target] = [order(first, from, [a]), order(second, to, [b])];
    await expectApplied(first, ordered);
    await expectApplied(second, target);
    await expectApplied(first, cancel(first, ordered.entityId, [{ ...a, qtyMilli: 1000 }]));
    const place = { ticketId: ordered.entityId, from, to, into: target.entityId };
    await expectApplied(first, move(first, place));
    await expectApplied(second, bill(second, to, [{ ...a, qtyMilli: 1000 }, b]));
    // บิลที่แยกมาถึงก่อนงานสั่ง แต่รวมแล้วไม่เกิน
    for (const till of [first, second]) {
      await expectApplied(
        till,
        bill(till, from, [{ ...late, qtyMilli: 1000 }], {
          ticketItems: [{ itemId: late.id, qtyMilli: 1000, orderedMilli: 2000 }],
        }),
      );
    }
    await expectApplied(first, order(first, from, [late]));
    expect(await viewOf(first)).toEqual({});
    expect(await auditOf(shop.shopId, 'ticket.overcharge')).toEqual([]);
  });

  it('จำนวนหรือสินค้าในบิลไม่ตรงกับรายการที่บอกว่าคิดเงินถูกกัก โต๊ะไม่ว่าง', async () => {
    const { shop, first } = await openPair();
    const table = await addTable(first);
    const [a, b, unknown] = [item(3000), item(), item(2000)];
    await expectApplied(first, order(first, table, [a, b]));
    const claims = (items: Item[]) => ({
      ticketItems: items.map(({ id, qtyMilli }) => ({ itemId: id, qtyMilli })),
    });
    const otherProduct = { ...first, productId: await addProduct(shop.shopId) };
    for (const wrong of [
      bill(first, table, [b], claims([a, b])),
      bill(first, table, [a, b], claims([b])),
      bill(first, table, [b], claims([b, unknown])),
      bill(otherProduct, table, [b]),
    ]) {
      expect(await sendOne(first, wrong)).toMatchObject({
        status: 'quarantined',
        errorCode: 'amount_mismatch',
      });
    }
    expect(await leftAt(first, table)).toEqual({ [a.id]: 3000, [b.id]: 1000 });
    // แถวในบิลรวมหลายรายการของสินค้าเดียวกันได้
    await expectApplied(first, bill(first, table, [item(4000)], claims([a, b])));
    expect(await viewOf(first)).toEqual({});
  });

  it('บิลของโต๊ะจากแอปรุ่นก่อนที่ไม่บอกรายการยังรับได้', async () => {
    const { first } = await openPair();
    const { ticketItems: _, ...payload } = bill(first, await addTable(first), [item()]).payload;
    await expectApplied(first, sale(first, payload));
  });
});

describe('ถามสิ่งที่เปลี่ยน', () => {
  it('ไม่มีอะไรเปลี่ยนได้ชุดว่าง และเลขที่ใหม่กว่าเซิร์ฟเวอร์ได้ชุดเต็ม', async () => {
    const { first } = await openPair();
    expect(await changesSince(first)).toMatchObject({ rev: 0, isFull: true, tickets: [] });
    const table = await addTable(first);
    await expectApplied(first, order(first, table, [item()]));
    const { rev } = await changesSince(first);
    expect(await changesSince(first, rev)).toEqual({
      rev,
      isFull: false,
      tickets: [],
      items: [],
      cancels: [],
      settlements: [],
    });
    const full = await changesSince(first, rev + 100);
    expect(full).toMatchObject({ rev, isFull: true });
    expect(full.items).toHaveLength(1);
    for (const since of ['', '-1', '1.5', 'x']) {
      expect((await first.client.get(`/v1/tickets?since=${since}`)).status).toBe(400);
    }
  });

  describe('ร้านเดียว 20 เครื่อง', () => {
    let first: Till;
    beforeAll(async () => {
      ({ first } = await openPair());
    });

    it('ถามพร้อมกันขณะสั่งและส่งบิล ไม่มีคำขอไหนได้ shop_busy', async () => {
      const table = await addTable(first);
      const follower = new Follower();
      let isDone = false;
      const poll = async () => {
        let since = 0;
        while (!isDone) ({ rev: since } = await changesSince(first, since));
      };
      const watching = Array.from({ length: 20 }, poll);
      try {
        for (let round = 0; round < 20; round += 1) {
          const items = Array.from({ length: 10 }, () => item());
          const reply = await send(first, [order(first, table, items), bill(first, table, items)]);
          expect(reply.results).toMatchObject([APPLIED, APPLIED]);
        }
      } finally {
        isDone = true;
      }
      await Promise.all(watching);
      expect(await follower.poll(first)).toEqual({});
    });
  });
});

describe('นับสต๊อกตอนโต๊ะยังไม่จ่าย', () => {
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const adjust = (till: Till, kind: 'receive' | 'count', qtyMilli: number, at: string): Send => ({
    opId: randomUUID(),
    seq: till.nextSeq(),
    type: 'stock.move',
    entityId: randomUUID(),
    occurredAt: at,
    payload: {
      kind,
      productId: till.productId,
      qtyMilli,
      staffId: till.staffId,
      approvedBy: null,
    },
  });
  /** ร้านที่มีของ 12 ชิ้นบนชั้น */
  async function openStocked() {
    const pair = await openPair();
    await expectApplied(pair.first, adjust(pair.first, 'receive', 12_000, minutesAgo(90)));
    return { ...pair, table: await addTable(pair.first) };
  }
  const onHand = async ({ productId }: Till) => {
    const [row] = await admin<{ on_hand: number }>(
      'SELECT on_hand_milli::float8 AS on_hand FROM pos.stock_balances WHERE product_id = $1',
      [productId],
    );
    return row?.on_hand;
  };
  const cuts = async (orderId: string) =>
    (
      await admin<{ delta: number; at: Date; cost: number }>(
        `SELECT delta_milli::float8 AS delta, occurred_at AS at, unit_cost_satang::float8 AS cost
         FROM pos.stock_movements WHERE source_id = $1 AND reason = 'sale' ORDER BY occurred_at`,
        [orderId],
      )
    ).map(({ delta, at, cost }) => [delta, at.toISOString(), cost]);
  /** ส่วนต่างที่ประวัติบอกเจ้าของ */
  const difference = async ({ shopId }: Till) => {
    const [row] = await admin<{ delta: number }>(
      `SELECT (after->>'delta_milli')::float8 AS delta FROM pos.audit_logs
       WHERE shop_id = $1 AND action = 'stock.count' ORDER BY occurred_at DESC LIMIT 1`,
      [shopId],
    );
    return row?.delta;
  };

  it('สั่งก่อนนับแล้วจ่าย ยอดเท่าที่นับ และประวัติไม่บอกว่าของขาด', async () => {
    const { first, table } = await openStocked();
    const water = item(2000);
    await expectApplied(first, order(first, table, [water], { at: minutesAgo(30) }));
    await expectApplied(first, adjust(first, 'count', 10_000, minutesAgo(20)));
    expect(await difference(first)).toBe(0);
    await expectApplied(first, bill(first, table, [water]));
    expect(await onHand(first)).toBe(10_000);
  });

  it('บิลเดียวที่สั่งก่อนและหลังนับจากสองเครื่อง หักเฉพาะของหลังนับ และบันทึกครบตามบิล', async () => {
    const { first, second, table } = await openStocked();
    const [before, after] = [item(2000), item(1000)];
    const [t1, t2] = [minutesAgo(30), minutesAgo(10)];
    await expectApplied(first, order(first, table, [before], { at: t1 }));
    await expectApplied(first, adjust(first, 'count', 10_000, minutesAgo(20)));
    await expectApplied(second, order(second, table, [after], { at: t2 }));
    const paid = bill(second, table, [before, after]);
    await expectApplied(second, paid);
    expect(await onHand(first)).toBe(9000);
    expect(await cuts(paid.entityId)).toEqual([
      [-2000, t1, 2000],
      [-1000, t2, 2000],
    ]);
  });

  it('แยกบิล ใบหนึ่งก่อนนับ อีกใบหลังนับ', async () => {
    const { first, table } = await openStocked();
    const water = item(2000);
    const half = { ...water, qtyMilli: 1000 };
    await expectApplied(first, order(first, table, [water], { at: minutesAgo(30) }));
    await expectApplied(first, bill(first, table, [half], { soldAt: minutesAgo(25) }));
    await expectApplied(first, adjust(first, 'count', 10_000, minutesAgo(20)));
    expect(await difference(first)).toBe(0);
    await expectApplied(first, bill(first, table, [half]));
    expect(await onHand(first)).toBe(10_000);
  });

  it('ของขาดจริงยังบอกในประวัติ แม้มีโต๊ะยังไม่จ่ายและมีของที่ยกเลิก', async () => {
    const { first, table } = await openStocked();
    const [water, cancelled] = [item(2000), item(3000)];
    const ticketId = randomUUID();
    const at = minutesAgo(30);
    await expectApplied(first, order(first, table, [water, cancelled], { ticketId, at }));
    await expectApplied(first, cancel(first, ticketId, [cancelled], minutesAgo(25)));
    await expectApplied(first, adjust(first, 'count', 9000, minutesAgo(20)));
    expect(await difference(first)).toBe(-1000);
  });

  it.each([
    ['หลังเวลาขาย', -60],
    ['ก่อนเปิดร้าน', 365 * 24 * 60],
  ])('เวลาสั่ง%sใช้เวลาขายแทน และบิลที่มาก่อนงานสั่งก็เช่นกัน', async (_name, minutes) => {
    const { first, table } = await openStocked();
    const [wrong, unknown] = [item(1000), item(1000)];
    await expectApplied(first, order(first, table, [wrong], { at: minutesAgo(minutes) }));
    for (const paid of [bill(first, table, [wrong]), bill(first, table, [unknown])]) {
      await expectApplied(first, paid);
      expect(await cuts(paid.entityId)).toEqual([[-1000, paid.payload.soldAt, 2000]]);
    }
    expect(await onHand(first)).toBe(10_000);
  });

  it('บิลที่มาก่อนงานสั่งใช้เวลาสั่งที่บิลบอก ส่วนงานสั่งที่มาทีหลังไม่ตัดซ้ำ', async () => {
    const { first, second, table } = await openStocked();
    const water = item(2000);
    const orderedAt = minutesAgo(30);
    const late = order(second, table, [water], { at: orderedAt });
    await expectApplied(first, adjust(first, 'count', 10_000, minutesAgo(20)));
    const claimed = { itemId: water.id, qtyMilli: 2000, orderedMilli: 2000 };
    const ticketItems = [{ ...claimed, productId: first.productId, orderedAt }];
    const paid = bill(first, table, [water], { ticketItems });
    await expectApplied(first, paid);
    await expectApplied(second, late);
    expect(await cuts(paid.entityId)).toEqual([[-2000, orderedAt, 2000]]);
    expect(await onHand(first)).toBe(10_000);
  });

  it('จ่ายพร้อมกับที่กำลังนับ ประวัติไม่บอกว่าขาด', async () => {
    const { first, second, table } = await openStocked();
    for (let round = 0; round < 25; round += 1) {
      const water = item(1000);
      const at = now();
      await expectApplied(first, order(first, table, [water], { at }));
      // ของก่อนรอบนี้ถูกนับเป็น 12 ใหม่ทุกครั้ง
      const paid = bill(first, table, [water]);
      const count = adjust(second, 'count', 11_000, now());
      await Promise.all([expectApplied(first, paid), expectApplied(second, count)]);
      expect(await difference(first), `รอบ ${round}`).toBe(0);
      await expectApplied(second, adjust(second, 'count', 12_000, now()));
    }
  });

  it('สินค้าที่ไม่ตัดสต๊อกไม่มีรายการ', async () => {
    const { first, table } = await openStocked();
    const free = item();
    await expectApplied(first, order(first, table, [free], { trackStock: false }));
    const paid = bill(first, table, [free]);
    for (const line of paid.payload.lines) line.trackStock = false;
    await expectApplied(first, paid);
    expect(await cuts(paid.entityId)).toEqual([]);
  });

  it('สั่ง ยกเลิก ย้าย รวม แยกบิล และนับแบบสุ่มจากสองเครื่อง ได้ยอดเท่าของจริง', async () => {
    const shops = Array.from({ length: 12 }, async () => {
      const { first, second, table: a } = await openStocked();
      const [b, c] = [await addTable(first), await addTable(first)];
      const pick = () => (Math.random() < 0.5 ? first : second);
      const [atA, atB] = [randomUUID(), randomUUID()];
      let onShelf = 12;
      const left: Item[] = [];
      for (let step = 0; step < 10; step += 1) {
        const at = minutesAgo(60 - step * 5);
        if (step === 4 || (step > 0 && Math.random() < 0.3)) {
          const till = pick();
          await expectApplied(till, adjust(till, 'count', onShelf * 1000, at));
          expect(await difference(first), 'ของไม่ได้หาย').toBe(0);
          continue;
        }
        const ordered = item(Math.random() < 0.5 ? 1000 : 2000);
        const [ticketId, table] = Math.random() < 0.5 ? [atA, a] : [atB, b];
        const till = pick();
        await expectApplied(till, order(till, table, [ordered], { ticketId, at }));
        // ยกเลิกก่อนหยิบ ของจึงยังอยู่บนชั้น
        if (Math.random() < 0.2) await expectApplied(till, cancel(till, ticketId, [ordered], at));
        else {
          left.push(ordered);
          onShelf -= ordered.qtyMilli / 1000;
        }
      }
      // บางโต๊ะอาจไม่มีใครสั่ง งานย้ายจึงไม่มีผล แต่บิลยังคิดเงินได้
      await sendOne(first, move(first, { ticketId: atA, from: a, to: c }));
      await sendOne(second, move(second, { ticketId: atB, from: b, to: c, into: atA }));
      const cut = Math.floor(Math.random() * (left.length + 1));
      for (const part of [left.slice(0, cut), left.slice(cut)]) {
        const till = pick();
        if (part.length > 0) await expectApplied(till, bill(till, c, part));
      }
      expect(await onHand(first)).toBe(onShelf * 1000);
    });
    await Promise.all(shops);
  });
});
