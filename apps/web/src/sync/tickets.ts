import { MAX_BILL_LINES, usesTables } from '@pos/core';
import { clearCart, EMPTY_CART, putUnpaidCart, readCartRows, readPaymentRows } from './cart.ts';
import type {
  Cart,
  CartTable,
  DeviceDatabase,
  HeldBill,
  NewOperation,
  Ticket,
  TicketCancel,
  TicketItem,
} from './database.ts';
import { MAX_HELD_BILLS } from './held-bills.ts';
import { LocalError, withLocalErrors } from './local-error.ts';
import { addOperations } from './operations.ts';
import {
  isSameOrder,
  mergeOrdered,
  type OrderedItem,
  orderedTotal,
  withRemaining,
} from './ticket-lines.ts';

/** บิลที่ทำอยู่และโต๊ะของบิลนั้น เปลี่ยนพร้อมกันเสมอ `table` เป็น `null` คือบิลหน้าร้าน */
export type PlacedCart = { cart: Cart; table: CartTable | null };

export type OpenTicket = Ticket & {
  /** เรียงตามที่สั่ง รวมที่ยกเลิกหมดแล้ว */
  items: OrderedItem[];
};

export type OpenTables = {
  /** โต๊ะที่ยังใช้อยู่ เรียงตามที่เจ้าของจัด ว่างเมื่อเจ้าของปิดสวิตช์ */
  tables: { id: string; name: string; zone: string | null }[];
  /** เรียงจากที่เปิดก่อน รวมโต๊ะที่เจ้าของเลิกใช้ไปแล้ว */
  tickets: OpenTicket[];
  /** ร้านมีจุดคิดเงินอื่น ซึ่งไม่เห็นโต๊ะที่เปิดจากเครื่องนี้ */
  hasOtherRegisters: boolean;
  /** ตามรหัส ไม่มีเมื่อพนักงานถูกลบออกจากเครื่องแล้ว */
  staffNames: Record<string, string>;
};

const EMPTY_ROUND: Cart = { ...EMPTY_CART, channel: 'dine_in' };

const ticketTables = ({ state, tickets, ticketItems, ticketCancels }: DeviceDatabase) => [
  state,
  tickets,
  ticketItems,
  ticketCancels,
];

function readWith<T>(database: DeviceDatabase, read: () => Promise<T>): Promise<T> {
  return withLocalErrors(() =>
    database.transaction('r', ticketTables(database), async () => {
      await database.requireDevice();
      return read();
    }),
  );
}

function writeWith<T>(database: DeviceDatabase, write: () => Promise<T>): Promise<T> {
  return withLocalErrors(() =>
    database.transaction('rw', [...ticketTables(database), database.operations], async () => {
      await database.requireSaleTab();
      return write();
    }),
  );
}

const byRound = (a: TicketItem, b: TicketItem) =>
  a.orderedAt === b.orderedAt ? a.position - b.position : a.orderedAt < b.orderedAt ? -1 : 1;

async function orderedItems(database: DeviceDatabase, ticketId: string): Promise<OrderedItem[]> {
  const items = await database.ticketItems.where({ ticketId }).toArray();
  const cancels = await database.ticketCancels.where({ ticketId }).toArray();
  return withRemaining(items.sort(byRound), cancels);
}

const isEmpty = (items: readonly OrderedItem[]) =>
  items.every(({ remainingMilli }) => remainingMilli <= 0);

/** เรียกใน transaction ที่เขียนตารางของโต๊ะได้ */
async function deleteTicket(database: DeviceDatabase, ticketId: string): Promise<void> {
  await database.tickets.delete(ticketId);
  await database.ticketItems.where({ ticketId }).delete();
  await database.ticketCancels.where({ ticketId }).delete();
}

const newTicket = ({ ticketId, mode: _mode, ...table }: CartTable): Ticket => ({
  ...table,
  id: ticketId,
  draft: [],
  bill: null,
});

/** จำนวนบิลเปิดค้าง เรียกใน transaction ที่อ่าน `tickets` ได้ */
export const countTicketRows = (database: DeviceDatabase): Promise<number> =>
  database.tickets.count();

export const readCartTable = (database: DeviceDatabase): Promise<CartTable | null> =>
  readWith(database, async () => (await database.readState('cartTable')) ?? null);

export const countTickets = (database: DeviceDatabase): Promise<number> =>
  readWith(database, () => countTicketRows(database));

export const hasTicketCancel = (database: DeviceDatabase, id: string): Promise<boolean> =>
  withLocalErrors(() =>
    database.transaction('r', database.state, database.operations, async () => {
      await database.requireDevice();
      return (await database.operations.get({ opId: id })) !== undefined;
    }),
  );

export const hasTicketItem = (database: DeviceDatabase, id: string): Promise<boolean> =>
  readWith(database, async () => (await database.ticketItems.get(id)) !== undefined);

const knownItems = new WeakMap<DeviceDatabase, Map<string, TicketItem>>();

/**
 * แถวของรายการเพิ่มหรือลบได้อย่างเดียว จึงอ่านเฉพาะรหัสที่ยังไม่เคยเห็น
 * อ่านใหม่หมดทุกครั้งทำให้หน้าโต๊ะเปิดช้าเมื่อมีหลายโต๊ะ
 */
async function readItemRows(database: DeviceDatabase): Promise<TicketItem[]> {
  const known = knownItems.get(database) ?? new Map<string, TicketItem>();
  const ids = await database.ticketItems.toCollection().primaryKeys();
  const missing = ids.filter((id) => !known.has(id));
  const added =
    missing.length === ids.length
      ? await database.ticketItems.toArray()
      : await database.ticketItems.bulkGet(missing);
  for (const item of added) if (item) known.set(item.id, item);
  const rows = ids.flatMap((id) => known.get(id) ?? []);
  knownItems.set(database, new Map(rows.map((item) => [item.id, item])));
  return rows;
}

/** ทุกโต๊ะในเครื่องนี้ สถานะและยอดคิดจากแถวทุกครั้ง */
export function readTables(database: DeviceDatabase): Promise<OpenTables> {
  const { diningTables, registers, shops, staff, ticketCancels, tickets } = database;
  return withLocalErrors(() =>
    database.transaction(
      'r',
      [...ticketTables(database), diningTables, registers, shops, staff],
      async (): Promise<OpenTables> => {
        await database.requireDevice();
        // อ่านพร้อมกัน รอทีละตารางช้ากว่ามากเมื่อมีหลายโต๊ะ
        const [shop, dining, itemRows, cancelRows, open, registerCount, people] = await Promise.all(
          [
            shops.toCollection().first(),
            diningTables.toArray(),
            readItemRows(database),
            ticketCancels.toArray(),
            tickets.toArray(),
            registers.count(),
            staff.toArray(),
          ],
        );
        const rows = shop && usesTables(shop) ? dining : [];
        const items = withRemaining(itemRows.sort(byRound), cancelRows);
        const byTicket = new Map<string, OrderedItem[]>();
        for (const item of items) {
          const found = byTicket.get(item.ticketId);
          if (found) found.push(item);
          else byTicket.set(item.ticketId, [item]);
        }
        return {
          tables: rows
            .sort((a, b) => a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : 1))
            .map(({ id, name, zone }) => ({ id, name, zone })),
          tickets: open
            .sort((a, b) => (a.openedAt < b.openedAt ? -1 : 1))
            .map((ticket) => ({ ...ticket, items: byTicket.get(ticket.id) ?? [] })),
          hasOtherRegisters: registerCount > 1,
          staffNames: Object.fromEntries(people.map(({ id, name }) => [id, name])),
        };
      },
    ),
  );
}

/**
 * เอาบิลที่ทำอยู่ไปเก็บในที่ของมัน บิลหน้าร้านไปเป็นบิลที่พัก รอบหรือบิลของโต๊ะกลับไปอยู่กับโต๊ะ
 * บิลที่รับเงินบางส่วนแล้วเก็บไม่ได้ เงินที่รับแล้วต้องไม่ค้างในบิลที่มองไม่เห็น
 */
async function putAwayCart(
  database: DeviceDatabase,
  cart: Cart,
  hold: Pick<HeldBill, 'id' | 'heldAt'> | null,
): Promise<void> {
  if ((await readPaymentRows(database)).length > 0) throw new LocalError('cart_has_payments');
  const table = await database.readState('cartTable');
  if (!table) {
    if (cart.lines.length === 0) return;
    if (!hold) throw new LocalError('ticket_changed');
    const held = (await database.readState('heldBills')) ?? [];
    if (held.length >= MAX_HELD_BILLS) throw new LocalError('too_many_held_bills');
    await database.writeState('heldBills', [...held, { ...cart, ...hold }]);
    return;
  }
  const { ticketId, mode } = table;
  const saved = await database.tickets.get(ticketId);
  if (mode === 'pay') {
    // บิลถูกลบไปแล้วเพราะปิดหรือยกเลิก ห้ามสร้างกลับมา
    if (!saved) throw new LocalError('ticket_changed');
    await database.tickets.put({ ...saved, bill: cart });
    return;
  }
  // แตะโต๊ะว่างแล้วออกมาโดยไม่ใส่อะไร โต๊ะยังว่าง
  if (cart.lines.length === 0 && isEmpty(await orderedItems(database, ticketId))) {
    return deleteTicket(database, ticketId);
  }
  await database.tickets.put({ ...(saved ?? newTicket(table)), draft: cart.lines });
}

export type OpenTableRequest = {
  /** รหัสบิลของโต๊ะ โต๊ะว่างใช้รหัสใหม่ สั่งซ้ำด้วยคำขอเดิมได้ผลเดิม */
  table: CartTable;
  /** บิลที่ทำอยู่ตามที่จอแสดง */
  current: Cart;
  /** รหัสและเวลาพักของบิลหน้าร้าน */
  hold: Pick<HeldBill, 'id' | 'heldAt'>;
};

/** เปิดโต๊ะเพื่อสั่งหรือคิดเงิน บิลที่ทำอยู่ถูกเก็บในที่ของมันพร้อมกัน */
export function openTable(
  database: DeviceDatabase,
  { table, current, hold }: OpenTableRequest,
): Promise<PlacedCart> {
  return writeWith(database, async () => {
    const now = await database.readState('cartTable');
    if (now?.ticketId === table.ticketId && now.mode === table.mode) {
      return { cart: await readCartRows(database), table: now };
    }
    await putAwayCart(database, current, hold);
    const saved = await database.tickets.get(table.ticketId);
    let cart = EMPTY_ROUND;
    if (table.mode === 'order') {
      const isTaken = await database.tickets.where({ tableId: table.tableId }).count();
      // โต๊ะที่จอเห็นว่าว่างมีบิลแล้ว หรือบิลที่จอเห็นปิดไปแล้ว
      if (!saved && isTaken > 0) throw new LocalError('ticket_changed');
      if (saved) {
        cart = { ...EMPTY_ROUND, lines: saved.draft };
        // รอบที่ยังไม่สั่งอยู่ที่เดียวเสมอ
        await database.tickets.put({ ...saved, draft: [] });
      }
    } else {
      const lines = mergeOrdered(await orderedItems(database, table.ticketId));
      if (!saved || saved.draft.length > 0 || lines.length === 0) {
        throw new LocalError('ticket_changed');
      }
      const isKept = saved.bill && isSameOrder(lines, saved.bill.lines);
      cart = isKept && saved.bill ? saved.bill : { ...EMPTY_ROUND, lines };
    }
    const placed = saved
      ? { ...table, tableName: saved.tableName, openedBy: saved.openedBy, openedAt: saved.openedAt }
      : table;
    await putUnpaidCart(database, cart);
    await database.writeState('cartTable', placed);
    return { cart, table: placed };
  });
}

/** กลับไปหน้าโต๊ะ สิ่งที่ทำค้างอยู่กับโต๊ะนั้น สั่งซ้ำได้ผลเดิม */
export function leaveTable(database: DeviceDatabase, table: CartTable, cart: Cart): Promise<void> {
  return writeWith(database, async () => {
    const now = await database.readState('cartTable');
    if (now?.ticketId !== table.ticketId) return;
    await putAwayCart(database, cart, null);
    await clearCart(database);
    await database.state.delete('cartTable');
  });
}

export type Round = {
  table: CartTable;
  items: readonly TicketItem[];
};

/** สั่งรอบที่ทำอยู่เข้าโต๊ะ สั่งซ้ำด้วยรหัสเดิมได้รอบเดียว ส่วนลดที่ใส่ไว้ถูกล้างเพราะยอดเปลี่ยน */
export function sendRound(database: DeviceDatabase, { table, items }: Round): Promise<void> {
  return writeWith(database, async () => {
    const [first] = items;
    if (!first) throw new LocalError('invalid_data');
    if (await database.ticketItems.get(first.id)) return;
    const now = await database.readState('cartTable');
    if (now?.ticketId !== table.ticketId || now.mode !== 'order') {
      throw new LocalError('ticket_changed');
    }
    const before = await database.ticketItems.where({ ticketId: table.ticketId }).toArray();
    const all = withRemaining([...before, ...items], []);
    // บิลที่ยาวกว่านี้เซิร์ฟเวอร์ไม่รับ จึงต้องหยุดก่อนลูกค้ากินเสร็จ
    if (mergeOrdered(all).length > MAX_BILL_LINES) throw new LocalError('ticket_full');
    const saved = await database.tickets.get(table.ticketId);
    await database.tickets.put({ ...(saved ?? newTicket(now)), draft: [], bill: null });
    await database.ticketItems.bulkAdd([...items]);
    await clearCart(database);
    await database.state.delete('cartTable');
  });
}

/** บิลของโต๊ะที่เปิดอยู่บนจอแก้จากที่อื่นไม่ได้ */
async function requireAway(database: DeviceDatabase, ticketId: string): Promise<void> {
  if ((await database.readState('cartTable'))?.ticketId === ticketId) {
    throw new LocalError('ticket_changed');
  }
}

/**
 * ยกเลิกรายการที่สั่งแล้วพร้อมบันทึกประวัติในครั้งเดียว `operation.opId` คือรหัสการยกเลิก
 * ส่วนลดที่ใส่ไว้ถูกล้างเพราะยอดเปลี่ยน ไม่เหลือรายการแล้วโต๊ะกลับมาว่าง
 */
export function cancelItem(
  database: DeviceDatabase,
  cancel: TicketCancel,
  operation: NewOperation,
): Promise<void> {
  return writeWith(database, async () => {
    if (await database.operations.get({ opId: operation.opId })) return;
    const { ticketId, itemId, qtyMilli } = cancel;
    await requireAway(database, ticketId);
    const ticket = await database.tickets.get(ticketId);
    const item = (await orderedItems(database, ticketId)).find(({ id }) => id === itemId);
    if (!ticket || !item || qtyMilli <= 0 || qtyMilli > item.remainingMilli) {
      throw new LocalError('ticket_changed');
    }
    await database.ticketCancels.add(cancel);
    await addOperations(database, [operation]);
    if (ticket.draft.length === 0 && isEmpty(await orderedItems(database, ticketId))) {
      return deleteTicket(database, ticketId);
    }
    await database.tickets.put({ ...ticket, bill: null });
  });
}

/** ยกเลิกทั้งโต๊ะพร้อมบันทึกประวัติ ยอดต้องตรงกับที่จอแสดง */
export function cancelTicket(
  database: DeviceDatabase,
  ticketId: string,
  expected: { totalSatang: number },
  operation: NewOperation,
): Promise<void> {
  return writeWith(database, async () => {
    if (await database.operations.get({ opId: operation.opId })) return;
    await requireAway(database, ticketId);
    const items = await orderedItems(database, ticketId);
    // ประวัติต้องบอกยอดที่ยกเลิกจริง
    if (isEmpty(items) || orderedTotal(mergeOrdered(items)) !== expected.totalSatang) {
      throw new LocalError('ticket_changed');
    }
    await addOperations(database, [operation]);
    await deleteTicket(database, ticketId);
  });
}

/** เรียกใน transaction ที่ปิดบิล บิลต้องเป็นของที่โต๊ะสั่งจริงทุกรายการ */
export async function requirePayableTable(
  database: DeviceDatabase,
  table: CartTable | undefined,
  cart: Cart,
): Promise<CartTable | null> {
  const now = (await database.readState('cartTable')) ?? null;
  if (now?.ticketId !== table?.ticketId) throw new LocalError('ticket_changed');
  if (!now) return null;
  const ticket = await database.tickets.get(now.ticketId);
  const lines = mergeOrdered(await orderedItems(database, now.ticketId));
  if (now.mode !== 'pay' || !ticket || ticket.draft.length > 0 || !isSameOrder(lines, cart.lines)) {
    throw new LocalError('ticket_changed');
  }
  return now;
}

/** เรียกใน transaction ที่บันทึกบิลของโต๊ะแล้ว โต๊ะกลับมาว่าง */
export async function closeTicket(database: DeviceDatabase, table: CartTable): Promise<void> {
  await deleteTicket(database, table.ticketId);
  await database.state.delete('cartTable');
}
