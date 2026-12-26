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
  { ticketId = randomUUID(), at = now() }: { ticketId?: string; at?: string } = {},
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

describe('งานมาถึงสลับลำดับ', () => {
  const permutations = <T>(values: T[]): T[][] =>
    values.length === 0
      ? [[]]
      : values.flatMap((value, index) =>
          permutations(values.toSpliced(index, 1)).map((rest) => [value, ...rest]),
        );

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
