import {
  MAX_BILL_LINES,
  serviceChargeRate,
  type TicketClaim,
  ticketMoveSchema,
  ticketOrderSchema,
  usesTables,
} from '@pos/core';
import type { Table } from 'dexie';
import { clearCart, EMPTY_CART, putUnpaidCart, readCartRows, readPaymentRows } from './cart.ts';
import type {
  Cart,
  CartTable,
  DeviceDatabase,
  HeldBill,
  Ticket,
  TicketCancel,
  TicketItem,
  TicketSettlement,
} from './database.ts';
import { MAX_HELD_BILLS } from './held-bills.ts';
import { LocalError, withLocalErrors } from './local-error.ts';
import { addOperations } from './operations.ts';
import { readStations } from './stations.ts';
import {
  isSameOrder,
  mergeOrdered,
  type OrderedItem,
  onlyChosen,
  orderedTotal,
  payableItems,
  withRemaining,
} from './ticket-lines.ts';
import { addSentMove, placeMove } from './ticket-move.ts';
import { type NewTicketCancel, type NewTicketMove, newTicketOrder } from './ticket-operation.ts';
import {
  byRound,
  joinDrafts,
  othersClaim,
  pendingOf,
  rootIn,
  ticketTables,
} from './ticket-rows.ts';

/** บิลที่ทำอยู่และโต๊ะของบิลนั้น เปลี่ยนพร้อมกันเสมอ `table` เป็น `null` คือบิลหน้าร้าน */
export type PlacedCart = { cart: Cart; table: CartTable | null };

/** รายการที่สั่งแล้วพร้อมสิ่งที่จอต้องบอก */
export type ShownItem = OrderedItem & {
  registerName: string;
  /** ยังไม่ถึงเซิร์ฟเวอร์ เครื่องอื่นจึงยังไม่เห็น */
  isUnsent: boolean;
};

export type OpenTicket = Omit<Ticket, 'mergedInto' | 'claim' | 'serverPlace'> & {
  /** บิลที่รวมอยู่ในบิลนี้ รวมตัวเอง */
  ids: string[];
  /** เรียงตามที่สั่ง รวมที่ยกเลิกหมดแล้ว ไม่รวมที่จ่ายครบแล้ว */
  items: ShownItem[];
  /** เครื่องอื่นที่กำลังคิดเงินตามที่รู้ล่าสุด */
  claim: TicketClaim | null;
};

export type OpenTables = {
  /** โต๊ะที่ยังใช้อยู่ เรียงตามที่เจ้าของจัด ว่างเมื่อเจ้าของปิดสวิตช์ */
  tables: { id: string; name: string; zone: string | null }[];
  /** เรียงจากที่เปิดก่อน รวมโต๊ะที่เจ้าของเลิกใช้ไปแล้ว */
  tickets: OpenTicket[];
  /** ร้านมีจุดอื่น ซึ่งอาจสั่งเข้าโต๊ะเดียวกัน */
  hasOtherRegisters: boolean;
  /** ชื่อจุดอื่นที่คิดเงินโต๊ะเดียวกันได้ */
  payAt: string[];
  /** ตามรหัส ไม่มีเมื่อพนักงานถูกลบออกจากเครื่องแล้ว */
  staffNames: Record<string, string>;
  /** อัตราค่าบริการของร้านตอนนี้ 0 คือไม่คิด */
  serviceChargeBp: number;
  /** การย้ายจากเครื่องนี้ที่ไม่มีผล และโต๊ะที่บิลอยู่ตอนนี้ */
  lostMoves: { id: string; from: string; to: string; now: string }[];
};

const EMPTY_ROUND: Cart = { ...EMPTY_CART, channel: 'dine_in' };

function readWith<T>(database: DeviceDatabase, read: () => Promise<T>): Promise<T> {
  return withLocalErrors(() =>
    database.transaction('r', ticketTables(database), async () => {
      await database.requireDevice();
      return read();
    }),
  );
}

function writeWith<T>(
  database: DeviceDatabase,
  write: () => Promise<T>,
  tables = ticketTables(database),
): Promise<T> {
  return withLocalErrors(() =>
    database.transaction('rw', tables, async () => {
      await database.requireSaleTab();
      return write();
    }),
  );
}

/** บิลหลักของโต๊ะพร้อมรายการจากทุกบิลที่รวมกัน `ticket` ไม่มีเมื่อยังไม่เคยสั่งหรือเซิร์ฟเวอร์บอกว่าโต๊ะว่างแล้ว */
type Bill = { ticket: Ticket | undefined; items: OrderedItem[] };

async function readBill(database: DeviceDatabase, ticketId: string): Promise<Bill> {
  const rows = new Map((await database.tickets.toArray()).map((row) => [row.id, row]));
  const root = rootIn(rows, ticketId);
  const ids = [...rows.values()].flatMap(({ id }) => (rootIn(rows, id) === root ? id : []));
  // `anyOf` อ่านทีละแถว ช้ากว่าอ่านทีละบิลมาก
  const ofBill = async (table: Pick<Table, 'where'>) =>
    (await Promise.all(ids.map((id) => table.where('ticketId').equals(id).toArray()))).flat();
  const [items, cancels, settlements]: [TicketItem[], TicketCancel[], TicketSettlement[]] =
    await Promise.all([
      ofBill(database.ticketItems),
      ofBill(database.ticketCancels),
      ofBill(database.ticketSettlements),
    ]);
  return { ticket: root, items: withRemaining(items.sort(byRound), cancels, settlements) };
}

const isEmpty = (items: readonly OrderedItem[]) =>
  items.every(({ remainingMilli }) => remainingMilli <= 0);

const newTicket = ({ ticketId, tableId, tableName, openedBy, openedAt }: CartTable): Ticket => ({
  ...{ id: ticketId, tableId, tableName, openedBy, openedAt },
  draft: [],
  bill: null,
});

export const readCartTable = (database: DeviceDatabase): Promise<CartTable | null> =>
  readWith(database, async () => (await database.readState('cartTable')) ?? null);

export const countTickets = (database: DeviceDatabase): Promise<number> =>
  readWith(database, async () => (await readOpenBills(database)).length);

export const hasTicketCancel = (database: DeviceDatabase, id: string): Promise<boolean> =>
  readWith(database, async () => (await database.operations.get({ opId: id })) !== undefined);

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

type OpenBill = { ticket: Ticket; ids: string[]; items: OrderedItem[] };

/** บิลหลักที่ยังมีรายการไม่จ่ายหรือรอบที่ยังไม่สั่ง เรียกใน transaction ที่อ่านตารางของโต๊ะได้ */
async function readOpenBills(database: DeviceDatabase): Promise<OpenBill[]> {
  // อ่านพร้อมกัน รอทีละตารางช้ากว่ามากเมื่อมีหลายโต๊ะ
  const [tickets, itemRows, cancels, settlements] = await Promise.all([
    database.tickets.toArray(),
    readItemRows(database),
    database.ticketCancels.toArray(),
    database.ticketSettlements.toArray(),
  ]);
  const rows = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  const bills = new Map<string, OpenBill>();
  for (const { id } of tickets) {
    const ticket = rootIn(rows, id);
    if (!ticket) continue;
    const bill = bills.get(ticket.id);
    if (bill) bill.ids.push(id);
    else bills.set(ticket.id, { ticket, ids: [id], items: [] });
  }
  for (const item of withRemaining(itemRows.sort(byRound), cancels, settlements)) {
    const root = rootIn(rows, item.ticketId);
    if (root) bills.get(root.id)?.items.push(item);
  }
  return [...bills.values()].filter(
    ({ ticket, items }) => ticket.draft.length > 0 || !isEmpty(items),
  );
}

const findOpenBill = async (database: DeviceDatabase, tableId: string) =>
  (await readOpenBills(database)).find(({ ticket }) => ticket.tableId === tableId)?.ticket;

/**
 * ปิดกะขณะมีโต๊ะเปิดได้เมื่อจุดอื่นคิดเงินต่อได้ รอบที่ยังไม่สั่งอยู่ในเครื่องนี้เครื่องเดียว
 * จึงต้องจบก่อน เรียกใน transaction ที่อ่านตารางของโต๊ะและ `registers` ได้
 */
export async function canLeaveTables(database: DeviceDatabase): Promise<boolean> {
  const bills = await readOpenBills(database);
  if (bills.length === 0) return true;
  const hasDraft = bills.some(({ ticket }) => ticket.draft.length > 0);
  return !hasDraft && (await readStations(database)).payAt.length > 0;
}

/** ทุกโต๊ะที่เครื่องนี้รู้ สถานะและยอดคิดจากแถวทุกครั้ง */
export function readTables(database: DeviceDatabase): Promise<OpenTables> {
  const { diningTables, registers, shops, staff } = database;
  return withLocalErrors(() =>
    database.transaction(
      'r',
      [...ticketTables(database), diningTables, registers, shops, staff],
      async (): Promise<OpenTables> => {
        const { deviceId } = await database.requireDevice();
        const [shop, dining, bills, stations, people, unsent] = await Promise.all([
          shops.toCollection().first(),
          diningTables.toArray(),
          readOpenBills(database),
          readStations(database),
          staff.toArray(),
          pendingOf(database, 'ticket.order').toArray(),
        ]);
        const rows = shop && usesTables(shop) ? dining : [];
        const unsentRounds = new Set(unsent.map(({ opId }) => opId));
        const sentMoves = (await database.readState('sentMoves')) ?? [];
        return {
          tables: rows
            .sort((a, b) => a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : 1))
            .map(({ id, name, zone }) => ({ id, name, zone })),
          tickets: bills
            .sort((a, b) => (a.ticket.openedAt < b.ticket.openedAt ? -1 : 1))
            .map(
              ({ ticket: { mergedInto: _root, serverPlace: _place, ...ticket }, ids, items }) => ({
                ...ticket,
                ids,
                claim: othersClaim(ticket, deviceId),
                items: items
                  .filter(({ settledMilli, remainingMilli }) => !settledMilli || remainingMilli > 0)
                  .map((item) => ({
                    ...item,
                    registerName: item.registerName ?? stations.ownName,
                    isUnsent: unsentRounds.has(item.roundId),
                  })),
              }),
            ),
          hasOtherRegisters: stations.hasOthers,
          payAt: stations.payAt,
          staffNames: Object.fromEntries(people.map(({ id, name }) => [id, name])),
          serviceChargeBp: shop ? serviceChargeRate(shop) : 0,
          lostMoves: sentMoves.flatMap(({ id, ticketId, from, to, isLost }) => {
            const bill = isLost && bills.find(({ ids }) => ids.includes(ticketId));
            return bill ? { id, from: from.name, to: to.name, now: bill.ticket.tableName } : [];
          }),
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
  const { ticket, items } = await readBill(database, table.ticketId);
  if (table.mode === 'pay') {
    // บิลที่แยกเลือกใหม่ได้ ไม่เก็บไว้เป็นบิลของทั้งโต๊ะ
    if (table.isSplit) return;
    // เครื่องอื่นคิดเงินหรือยกเลิกไปแล้ว ห้ามสร้างกลับมา
    if (ticket && !isEmpty(items)) await database.tickets.put({ ...ticket, bill: cart });
    return;
  }
  // แตะโต๊ะว่างแล้วออกมาโดยไม่ใส่อะไร โต๊ะยังว่าง
  if (cart.lines.length === 0 && items.length === 0) {
    return database.tickets.delete(table.ticketId);
  }
  // อีกเครื่องเปิดโต๊ะเดียวกันระหว่างที่เลือกอยู่ ต้องไม่ขึ้นเป็นสองโต๊ะ
  const main = ticket ? undefined : await findOpenBill(database, table.tableId);
  if (main) {
    const draft = joinDrafts(main.draft, cart.lines);
    return void (await database.tickets.put({ ...main, draft }));
  }
  await database.tickets.put({ ...(ticket ?? newTicket(table)), draft: cart.lines });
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
  const open = async () => {
    const now = await database.readState('cartTable');
    if (now?.ticketId === table.ticketId && now.mode === table.mode) {
      return { cart: await readCartRows(database), table: now };
    }
    await putAwayCart(database, current, hold);
    const { ticket, items } = await readBill(database, table.ticketId);
    let cart = EMPTY_ROUND;
    let placed = ticket
      ? {
          ...table,
          // อีกเครื่องย้ายโต๊ะระหว่างที่จอยังแสดงโต๊ะเดิมได้
          tableId: ticket.tableId,
          tableName: ticket.tableName,
          openedBy: ticket.openedBy,
          openedAt: ticket.openedAt,
        }
      : table;
    if (table.mode === 'order') {
      // โต๊ะที่จอเห็นว่าว่างมีบิลแล้ว หรือบิลที่จอเห็นปิดไปแล้ว
      if (!ticket && (await findOpenBill(database, table.tableId)))
        throw new LocalError('ticket_changed');
      if (ticket) {
        cart = { ...EMPTY_ROUND, lines: ticket.draft };
        // รอบที่ยังไม่สั่งอยู่ที่เดียวเสมอ
        await database.tickets.put({ ...ticket, draft: [] });
      }
    } else {
      const chosen = table.isSplit ? onlyChosen(items, table.items ?? []) : items;
      const lines = mergeOrdered(chosen ?? []);
      if (!ticket || !chosen || ticket.draft.length > 0 || lines.length === 0) {
        throw new LocalError('ticket_changed');
      }
      // ส่วนลดของทั้งโต๊ะใช้กับบิลที่แยกไม่ได้ เพราะเจ้าของอนุมัติจากยอดอื่น
      if (table.isSplit) await database.tickets.put({ ...ticket, bill: null });
      const isKept = !table.isSplit && ticket.bill && isSameOrder(lines, ticket.bill.lines);
      cart = isKept && ticket.bill ? ticket.bill : { ...EMPTY_ROUND, lines };
      const { deviceId } = await database.requireDevice();
      const seenClaim = othersClaim(ticket, deviceId);
      const shop = await database.shops.toCollection().first();
      const serviceChargeBp = shop ? serviceChargeRate(shop) : 0;
      placed = { ...placed, items: payableItems(chosen), seenClaim, serviceChargeBp };
    }
    await putUnpaidCart(database, cart);
    await database.writeState('cartTable', placed);
    return { cart, table: placed };
  };
  return writeWith(database, open, [...ticketTables(database), database.shops]);
}

/** ไม่คิดค่าบริการในบิลที่กำลังคิดเงิน หรือกลับมาคิดตามเดิม รับเงินไปแล้วเปลี่ยนไม่ได้ สั่งซ้ำได้ผลเดิม */
export function waiveServiceCharge(
  database: DeviceDatabase,
  { ticketId }: Pick<CartTable, 'ticketId'>,
  isWaived: boolean,
): Promise<void> {
  return writeWith(database, async () => {
    const now = await database.readState('cartTable');
    if (now?.ticketId !== ticketId || now.mode !== 'pay') throw new LocalError('ticket_changed');
    if ((await readPaymentRows(database)).length > 0) throw new LocalError('cart_has_payments');
    const { isServiceChargeWaived: _before, ...table } = now;
    await database.writeState('cartTable', {
      ...table,
      ...(isWaived && { isServiceChargeWaived: true as const }),
    });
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

/**
 * สั่งรอบที่ทำอยู่เข้าโต๊ะพร้อมงานที่ส่งให้เครื่องอื่นเห็น สั่งซ้ำด้วยรหัสเดิมได้รอบเดียว
 * ส่วนลดที่ใส่ไว้ถูกล้างเพราะยอดเปลี่ยน คืนชื่อโต๊ะที่บิลอยู่ เพราะเครื่องอื่นย้ายไปแล้วได้
 */
export function sendRound(database: DeviceDatabase, { table, items }: Round): Promise<string> {
  return writeWith(database, async () => {
    const [first, ...rest] = items;
    if (!first) throw new LocalError('invalid_data');
    if (await database.ticketItems.get(first.id)) {
      return (await readBill(database, first.ticketId)).ticket?.tableName ?? table.tableName;
    }
    const now = await database.readState('cartTable');
    if (now?.ticketId !== table.ticketId || now.mode !== 'order') {
      throw new LocalError('ticket_changed');
    }
    const { ticket, items: before } = await readBill(database, table.ticketId);
    // บิลที่ยาวกว่านี้เซิร์ฟเวอร์ไม่รับ จึงต้องหยุดก่อนลูกค้ากินเสร็จ
    if (mergeOrdered([...before, ...withRemaining(items, [])]).length > MAX_BILL_LINES) {
      throw new LocalError('ticket_full');
    }
    const operation = newTicketOrder(now, [first, ...rest]);
    // งานที่เซิร์ฟเวอร์อ่านไม่ได้จะถูกกัก และเครื่องอื่นไม่เห็นรอบนี้
    const parsed = ticketOrderSchema.safeParse(operation.payload);
    if (!parsed.success) throw new LocalError('invalid_data', { cause: parsed.error });
    if (ticket) await database.tickets.put({ ...ticket, bill: null });
    else {
      // อีกเครื่องเปิดโต๊ะเดียวกันระหว่างที่เลือกอยู่ เซิร์ฟเวอร์จะรวมเป็นบิลเดียวแบบนี้
      const main = await findOpenBill(database, now.tableId);
      if (main) await database.tickets.put({ ...main, bill: null });
      await database.tickets.put({ ...newTicket(now), ...(main && { mergedInto: main.id }) });
    }
    const { tableName } = now;
    await database.ticketItems.bulkAdd(items.map((item) => ({ ...item, tableName })));
    await addOperations(database, [operation]);
    await clearCart(database);
    await database.state.delete('cartTable');
    return ticket?.tableName ?? tableName;
  });
}

/**
 * ยกเลิกรายการที่สั่งแล้วพร้อมงานที่ส่งขึ้นเซิร์ฟเวอร์ในครั้งเดียว สั่งซ้ำได้ผลเดิม
 * ส่วนลดที่ใส่ไว้ถูกล้างเพราะยอดเปลี่ยน ไม่เหลือรายการแล้วโต๊ะกลับมาว่าง
 */
export function cancelOrdered(database: DeviceDatabase, operation: NewTicketCancel): Promise<void> {
  return writeWith(database, async () => {
    if (await database.operations.get({ opId: operation.opId })) return;
    const { entityId, occurredAt, payload } = operation;
    const { ticket, items } = await readBill(database, entityId);
    const cartTable = await database.readState('cartTable');
    // บิลของโต๊ะที่เปิดอยู่บนจอแก้จากที่อื่นไม่ได้
    const isOnScreen =
      cartTable && (await readBill(database, cartTable.ticketId)).ticket?.id === ticket?.id;
    if (!ticket || isOnScreen) throw new LocalError('ticket_changed');

    const cancelled = payload.items.map(({ itemId, qtyMilli }) => {
      const item = items.find(({ id }) => id === itemId);
      if (!item || qtyMilli > item.remainingMilli) throw new LocalError('ticket_changed');
      return { item, qtyMilli };
    });
    const { isWholeTicket, reason, cancelledBy } = payload;
    // ประวัติต้องบอกยอดที่ยกเลิกจริง และทั้งโต๊ะต้องไม่เหลือรายการที่เพิ่งมาจากเครื่องอื่น
    const total = orderedTotal(
      mergeOrdered(cancelled.map(({ item, qtyMilli }) => ({ ...item, remainingMilli: qtyMilli }))),
    );
    const isWhole =
      cancelled.length === payableItems(items).length &&
      cancelled.every(({ item, qtyMilli }) => qtyMilli === item.remainingMilli);
    if (total !== payload.totalSatang || (isWholeTicket && !isWhole)) {
      throw new LocalError('ticket_changed');
    }
    await database.ticketCancels.bulkAdd(
      payload.items.map(({ id, itemId, qtyMilli }, index): TicketCancel => {
        const ticketId = cancelled[index]?.item.ticketId ?? ticket.id;
        return { id, ticketId, itemId, qtyMilli, reason, cancelledBy, cancelledAt: occurredAt };
      }),
    );
    await addOperations(database, [operation]);
    await database.tickets.put({
      ...ticket,
      bill: null,
      draft: isWholeTicket ? [] : ticket.draft,
    });
  });
}

export type TableMove = {
  /** สร้างครั้งเดียวต่อการกดยืนยัน */
  operation: NewTicketMove;
  /** มีแต่รอบที่ยังไม่สั่ง เครื่องอื่นไม่รู้จักโต๊ะนี้ จึงย้ายในเครื่องอย่างเดียว */
  isDraftOnly: boolean;
};

/**
 * ย้ายบิลไปอีกโต๊ะ หรือรวมกับบิลที่โต๊ะนั้น พร้อมงานที่ส่งขึ้นเซิร์ฟเวอร์ในครั้งเดียว (ADR R4-01)
 * สั่งซ้ำได้ผลเดิม คืนรหัสบิลที่ปลายทาง
 */
export function moveTable(
  database: DeviceDatabase,
  { operation, isDraftOnly }: TableMove,
): Promise<string | null> {
  return writeWith(database, async () => {
    const { opId, entityId, payload } = operation;
    const { from, to, into } = payload;
    const bills = await readOpenBills(database);
    const atDestination = bills.find(({ ticket }) => ticket.tableId === to.id);
    const moving = bills.find(({ ids }) => ids.includes(entityId));
    const isMoved = isDraftOnly
      ? !moving?.ticket.draft.length
      : (await database.operations.get({ opId })) !== undefined;
    if (isMoved) return atDestination?.ticket.id ?? null;

    const { deviceId } = await database.requireDevice();
    const cartTable = await database.readState('cartTable');
    const isBusy = (bill: OpenBill | undefined) =>
      bill !== undefined &&
      (othersClaim(bill.ticket, deviceId) !== null ||
        (cartTable !== undefined && bill.ids.includes(cartTable.ticketId)));
    if (!moving || moving.ticket.tableId !== from.id || isBusy(moving) || isBusy(atDestination)) {
      throw new LocalError('ticket_changed');
    }
    // คนขายยืนยันจากยอดที่เห็น รายการที่เพิ่งมาจากเครื่องอื่นต้องไม่ถูกรวมโดยไม่รู้
    const paidAt = atDestination && !isEmpty(atDestination.items) ? atDestination : null;
    const isSeen =
      isEmpty(moving.items) === isDraftOnly &&
      orderedTotal(mergeOrdered(moving.items)) === payload.totalSatang &&
      (paidAt?.ticket.id ?? null) === (into?.ticketId ?? null) &&
      (!paidAt || orderedTotal(mergeOrdered(paidAt.items)) === into?.totalSatang);
    if (!isSeen) throw new LocalError('ticket_changed');

    if (isDraftOnly) {
      const { ticket, items } = moving;
      const draft = joinDrafts(atDestination?.ticket.draft ?? [], ticket.draft);
      if (items.length > 0) await database.tickets.put({ ...ticket, draft: [], bill: null });
      else await database.tickets.delete(ticket.id);
      const { openedBy, openedAt } = ticket;
      const place = { ticketId: opId, tableId: to.id, tableName: to.name };
      const main =
        atDestination?.ticket ?? newTicket({ ...place, openedBy, openedAt, mode: 'order' });
      await database.tickets.put({ ...main, draft, bill: null });
      return main.id;
    }

    const parsed = ticketMoveSchema.safeParse(payload);
    if (!parsed.success) throw new LocalError('invalid_data', { cause: parsed.error });
    const before = new Map((await database.tickets.toArray()).map((row) => [row.id, row]));
    const rows = new Map(before);
    const unpaid = new Set(bills.flatMap(({ ticket, items }) => (isEmpty(items) ? [] : ticket.id)));
    if (!placeMove(rows, entityId, payload, { unpaid, deviceId })) {
      throw new LocalError('ticket_changed');
    }
    await database.tickets.bulkPut([...rows.values()].filter((row) => before.get(row.id) !== row));
    await addOperations(database, [operation]);
    const sent = (await database.readState('sentMoves')) ?? [];
    const intoId = into?.ticketId ?? null;
    const move = { id: opId, ticketId: entityId, intoId, from, to, isLost: false };
    await database.writeState('sentMoves', addSentMove(rows, sent, move));
    // เซิร์ฟเวอร์อาจตอบว่าไม่มีผล ต้องถามชุดเต็มหลังส่งเพื่อรู้ที่อยู่จริง
    await database.writeState('ticketRecheck', true);
    return rootIn(rows, entityId)?.id ?? null;
  });
}

/** `isDraftOnly` ไม่มีงานให้หา ดูจากรอบที่ย้ายออกไปแล้ว */
export const hasMovedTable = (database: DeviceDatabase, { operation, isDraftOnly }: TableMove) =>
  readWith(database, async () =>
    isDraftOnly
      ? !(await database.tickets.get(operation.entityId))?.draft.length
      : (await database.operations.get({ opId: operation.opId })) !== undefined,
  );

/** คนขายรับทราบแล้วว่าการย้ายไม่มีผล */
export const forgetLostMove = (database: DeviceDatabase, id: string): Promise<void> =>
  writeWith(database, async () => {
    const sent = (await database.readState('sentMoves')) ?? [];
    await database.writeState(
      'sentMoves',
      sent.filter((move) => move.id !== id),
    );
  });

/** สถานะของโต๊ะตามที่เครื่องนี้รู้ `claim` คือเครื่องอื่นที่กำลังคิดเงิน */
export const readClaim = (database: DeviceDatabase, ticketId: string) =>
  readWith(database, async () => {
    const { ticket, items } = await readBill(database, ticketId);
    const { deviceId } = await database.requireDevice();
    return { claim: ticket ? othersClaim(ticket, deviceId) : null, isOpen: !isEmpty(items) };
  });

/** สิ่งที่เปลี่ยนไปจากตอนเปิดหน้าคิดเงิน */
export type PayProblem =
  /** เครื่องอื่นจองคิดเงินแทน */
  | { name: 'taken'; claim: TicketClaim }
  /** ไม่เหลือรายการที่ต้องจ่ายแล้ว */
  | { name: 'gone' }
  /** มีรายการเพิ่มหรือถูกยกเลิก */
  | { name: 'changed' };

async function findPayProblem(
  database: DeviceDatabase,
  { ticketId, items: expected, isSplit, seenClaim }: CartTable,
): Promise<PayProblem | null> {
  const { ticket, items } = await readBill(database, ticketId);
  const { deviceId } = await database.requireDevice();
  const claim = ticket ? othersClaim(ticket, deviceId) : null;
  const isSeen =
    claim?.deviceId === seenClaim?.deviceId && claim?.claimedAt === seenClaim?.claimedAt;
  if (claim && !isSeen) return { name: 'taken', claim };
  const now = payableItems(items);
  if (now.length === 0) return { name: 'gone' };
  // รายการที่เครื่องอื่นสั่งเพิ่มไม่เกี่ยวกับบิลที่แยก
  if (isSplit) return onlyChosen(items, expected ?? []) ? null : { name: 'changed' };
  const isSame =
    !expected ||
    (now.length === expected.length &&
      expected.every(({ itemId, qtyMilli }) =>
        now.some((item) => item.itemId === itemId && item.qtyMilli === qtyMilli),
      ));
  return isSame ? null : { name: 'changed' };
}

/** `null` คือคิดเงินต่อได้ หรือไม่ได้คิดเงินโต๊ะอยู่ */
export const readPayProblem = (database: DeviceDatabase): Promise<PayProblem | null> =>
  readWith(database, async () => {
    const table = await database.readState('cartTable');
    return table?.mode === 'pay' ? findPayProblem(database, table) : null;
  });

/** โต๊ะของบิลที่กำลังปิด พร้อมรายการที่บิลนี้คิดเงิน */
export type PaidTable = CartTable & { items: NonNullable<CartTable['items']> };

/**
 * เรียกใน transaction ที่ปิดบิล บิลต้องเป็นของที่โต๊ะสั่งจริงทุกรายการ
 * รับเงินบางส่วนไปแล้วต้องปิดบิลเดิมได้เสมอ แม้เครื่องอื่นเปลี่ยนโต๊ะนี้ไปแล้ว
 */
export async function requirePayableTable(
  database: DeviceDatabase,
  table: CartTable | undefined,
  cart: Cart,
): Promise<PaidTable | null> {
  const now = (await database.readState('cartTable')) ?? null;
  if (now?.ticketId !== table?.ticketId) throw new LocalError('ticket_changed');
  if (!now) return null;
  if (now.mode !== 'pay') throw new LocalError('ticket_changed');
  if (now.items && (await readPaymentRows(database)).length > 0) {
    return { ...now, items: now.items };
  }
  const { items } = await readBill(database, now.ticketId);
  const chosen = now.isSplit ? onlyChosen(items, now.items ?? []) : items;
  const isPayable = chosen && !(await findPayProblem(database, now));
  if (!isPayable || !isSameOrder(mergeOrdered(chosen), cart.lines)) {
    throw new LocalError('ticket_changed');
  }
  return { ...now, items: payableItems(chosen) };
}

/** สิ่งที่ยังไม่จ่ายของโต๊ะ เรียกใน transaction ที่อ่านตารางของโต๊ะได้ */
export const readUnpaidLines = async (database: DeviceDatabase, ticketId: string) =>
  mergeOrdered((await readBill(database, ticketId)).items);

/** เรียกใน transaction ที่บันทึกบิลของโต๊ะแล้ว รายการที่บิลนี้ไม่ได้คิดเงินยังค้างที่โต๊ะ */
export async function closeTicket(
  database: DeviceDatabase,
  { ticketId, items }: PaidTable,
  orderId: string,
): Promise<void> {
  const rows = await database.ticketItems.bulkGet(items.map(({ itemId }) => itemId));
  await database.ticketSettlements.bulkAdd(
    items.map(({ itemId, qtyMilli }, index) => ({
      ...{ orderId, itemId, qtyMilli },
      ticketId: rows[index]?.ticketId ?? ticketId,
    })),
  );
  const { ticket } = await readBill(database, ticketId);
  if (ticket) await database.tickets.put({ ...ticket, bill: null });
  await database.state.delete('cartTable');
}
