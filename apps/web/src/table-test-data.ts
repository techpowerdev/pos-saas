import type { PullResponse, TicketChanges } from '@pos/core';
import { testCartLine, testId } from './storage-test-data.ts';
import {
  applyTicketChanges,
  type CartLine,
  type CartTable,
  type Checkout,
  cancelOrdered,
  closeBill,
  type DeviceDatabase,
  EMPTY_CART,
  leaveTable,
  mergeOrdered,
  moveTable,
  newTicketCancel,
  newTicketMove,
  openTable,
  orderedTotal,
  readCart,
  readCartTable,
  readHeldBills,
  readTables,
  readTicketCursor,
  saveCart,
  sendRound,
  type TicketItem,
  toTicketLine,
} from './sync/index.ts';

/** โต๊ะและบิลเปิดค้างสมมติ ใช้กับชุดทดสอบเท่านั้น */

const SOLD_AT = '2026-12-25T03:00:00.000Z';
const STAFF_ID = testId(12, 1);

export const testTable = (n: number, zone: string | null = null) => ({
  id: testId(18, n),
  rev: 1,
  archivedAt: null,
  branchId: testId(3, 1),
  zone,
  name: String(n),
  sortOrder: n,
});

/** ร้านเดิมที่เปิดใช้โต๊ะ และมีโต๊ะ 1 ถึง `count` */
export const withTables = (
  data: PullResponse,
  count: number,
  serviceChargeBp = 0,
): PullResponse => ({
  ...data,
  shops: data.shops.map((shop) => ({
    ...shop,
    modules: { ...shop.modules, tables: true, service_charge_bp: serviceChargeBp },
  })),
  diningTables: Array.from({ length: count }, (_, index) =>
    testTable(index + 1, index % 2 ? 'ในร้าน' : 'สวน'),
  ),
});

const cartTable = (n: number, mode: CartTable['mode'] = 'order'): CartTable => ({
  ticketId: testId(19, n),
  tableId: testId(18, n),
  tableName: String(n),
  openedBy: STAFF_ID,
  openedAt: SOLD_AT,
  mode,
});
const itemId = (ticket: number, round: number) => testId(20, ticket * 100 + round);

function orderedItem(ticket: number, round: number, position: number, line: CartLine): TicketItem {
  return {
    id: position === 0 ? itemId(ticket, round) : crypto.randomUUID(),
    ticketId: testId(19, ticket),
    roundId: testId(21, ticket * 100 + round),
    position,
    orderedBy: STAFF_ID,
    orderedAt: `2026-12-25T03:0${round}:00.000Z`,
    line,
  };
}

const HOLD = { id: testId(22, 1), heldAt: SOLD_AT };
const order = async (database: DeviceDatabase, table: number, round: number, line: CartLine) => {
  const current = await readCart(database);
  await openTable(database, { table: cartTable(table), current, hold: HOLD });
  await saveCart(database, { ...EMPTY_CART, channel: 'dine_in', lines: [line] });
  const items = [orderedItem(table, round, 0, line)];
  return () => sendRound(database, { table: cartTable(table), items });
};

export type TableAction =
  | 'send'
  | 'switch'
  | 'cancelItem'
  | 'cancelTicket'
  | 'close'
  | 'receive'
  | 'move'
  | 'merge'
  | 'split';

const serverTicket = (id: number, table: number, isOpen: boolean) => ({
  ...{ id: testId(19, id), tableId: testId(18, table), tableName: String(table), isOpen },
  ...{ openedBy: STAFF_ID, openedAt: SOLD_AT, mergedInto: null, claim: null },
});
const serverItem = (ticket: number, round: number, line: CartLine) => {
  const { line: _line, ...item } = orderedItem(ticket, round, 0, line);
  return {
    ...{ ...item, registerName: 'จุด 2', qtyMilli: line.qtyMilli, line: toTicketLine(line) },
  };
};

/**
 * คำตอบที่กระทบทุกอย่างพร้อมกัน: โต๊ะ 1 มีรอบจากเครื่องอื่นและถูกยกเลิกหนึ่งรายการ
 * โต๊ะ 2 ถูกเปิดจากเครื่องอื่นก่อน และโต๊ะ 3 จ่ายที่เครื่องอื่นแล้ว
 */
const SERVER_CHANGES: TicketChanges = {
  rev: 9,
  isFull: false,
  tickets: [serverTicket(1, 1, true), serverTicket(52, 2, true), serverTicket(3, 3, false)],
  items: [
    serverItem(1, 1, testCartLine(1)),
    serverItem(1, 4, testCartLine(4)),
    serverItem(52, 5, testCartLine(5)),
  ],
  cancels: [
    {
      ...{ id: testId(24, 1), itemId: itemId(1, 1), qtyMilli: 1000, reason: 'wrong_order' },
      ...{ cancelledBy: STAFF_ID, cancelledAt: SOLD_AT },
    },
  ],
  settlements: [],
};

/** โต๊ะ 3 สั่งแล้ว ทุกงานถึงเซิร์ฟเวอร์แล้วยกเว้นรอบที่สองของโต๊ะ 1 */
async function prepareReceive(database: DeviceDatabase) {
  await leaveTable(database, cartTable(2), await readCart(database));
  await (await order(database, 3, 1, testCartLine(6)))();
  await database.operations
    .filter(({ opId }) => opId !== testId(21, 102))
    .modify((operation) => {
      delete operation.pendingSeq;
      operation.result = { status: 'applied', errorCode: null };
    });
  const cursor = await readTicketCursor(database);
  return () => applyTicketChanges(database, SERVER_CHANGES, cursor);
}

/**
 * จัดเครื่องให้เหมือนเดิมทุกครั้ง: บิลหน้าร้านถูกพัก โต๊ะ 1 สั่งแล้วสองรอบ โต๊ะ 2 กำลังเลือกรอบแรก
 * คืนการกระทำที่สั่งซ้ำได้ด้วยคำขอเดิม
 */
export async function prepareTableAction(
  database: DeviceDatabase,
  action: TableAction,
  round: number,
): Promise<() => Promise<unknown>> {
  const { tickets, ticketItems, ticketCancels, ticketSettlements, operations, state } = database;
  for (const table of [tickets, ticketItems, ticketCancels, ticketSettlements, operations])
    await table.clear();
  await state.bulkDelete([
    'cartTable',
    'heldBills',
    'cartPayments',
    'ticketRev',
    'ticketRecheck',
    'sentMoves',
  ]);
  await saveCart(database, { ...EMPTY_CART, lines: [testCartLine(9)] });
  await (await order(database, 1, 1, testCartLine(1)))();
  await (await order(database, 1, 2, testCartLine(2)))();
  const send = await order(database, 2, 1, testCartLine(3));
  if (action === 'send') return send;
  if (action === 'receive') return prepareReceive(database);

  const current = await readCart(database);
  const first = cartTable(1);
  if (action === 'switch') {
    return () => openTable(database, { table: first, current, hold: HOLD });
  }
  await leaveTable(database, cartTable(2), current);
  const { ticketId, tableName } = first;
  if (action === 'cancelItem' || action === 'cancelTicket') {
    const isWholeTicket = action === 'cancelTicket';
    const cancelled = isWholeTicket ? [1, 2] : [2];
    const operation = newTicketCancel(ticketId, new Date().toISOString(), {
      ...{ tableName, cancelledBy: STAFF_ID, reason: 'wrong_order', isWholeTicket },
      totalSatang: isWholeTicket ? 3000 : 1000,
      items: cancelled.map((n) => {
        const { name, unitName, qtyMilli } = testCartLine(n);
        return {
          ...{ itemId: itemId(1, n), name, unitName },
          qtyMilli: isWholeTicket ? qtyMilli : 1000,
        };
      }),
    });
    return () => cancelOrdered(database, operation);
  }
  if (action === 'move' || action === 'merge') {
    // โต๊ะ 2 มีแต่รอบที่ยังไม่สั่ง จึงเป็นการย้าย ส่วนโต๊ะ 3 สั่งแล้ว จึงเป็นการรวม
    if (action === 'merge') await (await order(database, 3, 1, testCartLine(4)))();
    const to = action === 'merge' ? 3 : 2;
    const totalOf = async (n: number) => {
      const { tickets } = await readTables(database);
      const ticket = tickets.find(({ tableId }) => tableId === testId(18, n));
      const total = orderedTotal(mergeOrdered(ticket?.items ?? []));
      if (total === null) throw new Error('อ่านยอดไม่ได้');
      return total;
    };
    const operation = newTicketMove(ticketId, new Date().toISOString(), {
      from: { id: testId(18, 1), name: '1' },
      to: { id: testId(18, to), name: String(to) },
      into: action === 'merge' ? { ticketId: testId(19, 3), totalSatang: await totalOf(3) } : null,
      ...{ openedBy: STAFF_ID, openedAt: SOLD_AT, movedBy: STAFF_ID },
      totalSatang: await totalOf(1),
    });
    return () => moveTable(database, { operation, isDraftOnly: false });
  }
  const chosen = [{ itemId: itemId(1, 2), qtyMilli: 1000 }];
  const isSplit = action === 'split';
  const pay = { ...cartTable(1, 'pay'), ...(isSplit && { isSplit, items: chosen }) };
  const amountSatang = isSplit ? 1000 : 3000;
  const { cart } = await openTable(database, { table: pay, current: EMPTY_CART, hold: HOLD });
  const checkout: Checkout = {
    opId: testId(14, round),
    orderId: testId(15, round),
    documentId: testId(16, round),
    soldAt: SOLD_AT,
    staffId: STAFF_ID,
    cart,
    table: pay,
    payments: [{ method: 'cash', amountSatang, tenderedSatang: amountSatang, paidAt: SOLD_AT }],
    totalSatang: amountSatang,
    discountApprovedBy: null,
  };
  return () => closeBill(database, checkout);
}

const linesText = (lines: readonly CartLine[]) =>
  lines.map(({ name, qtyMilli }) => `${name} ${qtyMilli / 1000}`);

/** รายการทุกชิ้นอยู่ที่ไหน ไม่มีรหัสที่ต่างกันในแต่ละครั้ง */
export async function describeTables(database: DeviceDatabase) {
  const cart = await readCart(database);
  const table = await readCartTable(database);
  const { tickets } = await readTables(database);
  const operations = await database.operations.toArray();
  return {
    cart: linesText(cart.lines),
    at: table && `${table.tableName} ${table.mode}`,
    held: (await readHeldBills(database)).map(({ lines }) => linesText(lines)),
    tickets: tickets
      .map(({ tableName, draft, items }) => ({
        table: tableName,
        draft: linesText(draft),
        items: items.flatMap(({ line, remainingMilli }) =>
          linesText([{ ...line, qtyMilli: remainingMilli }]),
        ),
      }))
      .sort((a, b) => Number(a.table) - Number(b.table)),
    sent: operations.map(({ type }) => type),
  };
}

/** ทุกโต๊ะมีลูกค้า โต๊ะละ `items` รายการ */
export async function fillTables(database: DeviceDatabase, count: number, items: number) {
  const openedAt = new Date().toISOString();
  await database.tickets.bulkPut(
    Array.from({ length: count }, (_, index) => {
      const { mode: _mode, ticketId, ...table } = cartTable(index + 1);
      return { ...table, id: ticketId, openedAt, draft: [], bill: null };
    }),
  );
  await database.ticketItems.bulkPut(
    Array.from({ length: count * items }, (_, index) => {
      const position = index % items;
      const line = { ...testCartLine(1), productId: testId(6, position + 1) };
      return {
        ...orderedItem(Math.floor(index / items) + 1, 1, position, line),
        id: testId(23, index),
      };
    }),
  );
}
