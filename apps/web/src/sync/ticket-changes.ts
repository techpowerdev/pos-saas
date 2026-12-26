import type { TicketChanges } from '@pos/core';
import type { CartLine, DeviceDatabase, Ticket, TicketItem } from './database.ts';
import { withLocalErrors } from './local-error.ts';
import { type OrderedItem, withRemaining } from './ticket-lines.ts';
import { pendingOf, rootIn, ticketTables } from './ticket-rows.ts';

/** สิ่งที่เครื่องมีก่อนถาม ใช้บอกว่ารายการไหนที่คำตอบยังไม่รู้จัก */
export type TicketCursor = {
  since: number;
  /** งานหลังลำดับนี้เกิดหลังถาม */
  lastSeq: number;
  /** รอบที่ยังไม่ส่งตอนถาม */
  unsentRounds: ReadonlySet<string>;
};

/** ต้องอ่านก่อนถามเซิร์ฟเวอร์ทุกครั้ง */
export const readTicketCursor = (database: DeviceDatabase): Promise<TicketCursor> =>
  withLocalErrors(() =>
    database.transaction('r', database.state, database.operations, async () => {
      await database.requireActiveDevice();
      const unsent = await pendingOf(database, 'ticket.order').toArray();
      return {
        since: (await database.readState('ticketRev')) ?? 0,
        lastSeq: (await database.readState('lastSeq')) ?? 0,
        unsentRounds: new Set(unsent.map(({ opId }) => opId)),
      };
    }),
  );

const toItem = ({ qtyMilli, line, ...item }: TicketChanges['items'][number]): TicketItem => ({
  ...item,
  line: { ...line, id: item.position + 1, qtyMilli },
});

/** รอบที่ยังไม่สั่งของบิลที่ถูกรวมต้องไปอยู่กับบิลหลัก ไม่งั้นมองไม่เห็น */
function moveDrafts(rows: Map<string, Ticket>): void {
  for (const ticket of [...rows.values()]) {
    const root = rootIn(rows, ticket.id);
    if (!root || root.id === ticket.id || ticket.draft.length === 0) continue;
    const draft = [...root.draft, ...ticket.draft].map(
      (line, index): CartLine => ({ ...line, id: index + 1 }),
    );
    rows.set(root.id, { ...root, draft });
    rows.set(ticket.id, { ...ticket, draft: [] });
  }
}

/** โต๊ะที่เปิดจากเครื่องนี้และยังไม่ถึงเซิร์ฟเวอร์ รวมกับบิลที่โต๊ะนั้นมีอยู่แล้วแบบเดียวกับที่เซิร์ฟเวอร์จะทำ */
function mergeUnsent(rows: Map<string, Ticket>, isOpen: ReadonlyMap<string, boolean>): void {
  const mainOf = new Map<string, string>();
  for (const { id, tableId, mergedInto } of rows.values()) {
    if (mergedInto === null && isOpen.get(id) !== false) mainOf.set(tableId, id);
  }
  for (const ticket of [...rows.values()]) {
    const mergedInto = mainOf.get(ticket.tableId);
    // เซิร์ฟเวอร์บอกช่องนี้เสมอ ไม่มีจึงแปลว่ายังไม่เคยได้คำตอบ
    if (ticket.mergedInto === undefined && mergedInto) {
      rows.set(ticket.id, { ...ticket, mergedInto });
    }
  }
}

/** ลบรายการของบิลที่จบแล้ว ยกเว้นที่เซิร์ฟเวอร์อาจยังไม่รู้จัก คืนรหัสบิลที่ยังเหลือรายการ */
async function deleteClosed(
  database: DeviceDatabase,
  ticketIds: readonly string[],
  cursor: TicketCursor,
): Promise<Set<string>> {
  const { ticketItems, ticketCancels, ticketSettlements, operations } = database;
  const items = await ticketItems.where('ticketId').anyOf(ticketIds).toArray();
  if (items.length === 0) return new Set();
  const cancels = await ticketCancels.where('ticketId').anyOf(ticketIds).toArray();
  const settlements = await ticketSettlements.where('ticketId').anyOf(ticketIds).toArray();
  const rounds = [...new Set(items.map(({ roundId }) => roundId))];
  const orders = new Map(
    (await operations.where('opId').anyOf(rounds).toArray()).map((order) => [order.opId, order]),
  );
  const isKept = ({ roundId, remainingMilli }: OrderedItem) => {
    const order = orders.get(roundId);
    if (!order) return false;
    const isNewer = order.seq > cursor.lastSeq || cursor.unsentRounds.has(roundId);
    // รอบที่ถูกกักยังไม่เข้าโต๊ะบนเซิร์ฟเวอร์ ถ้าลบ จะไม่มีใครเก็บเงินรายการนั้น
    const isHeldBack = order.result?.status === 'quarantined' && remainingMilli > 0;
    return isNewer || order.pendingSeq !== undefined || isHeldBack;
  };
  const kept = withRemaining(items, cancels, settlements).filter(isKept);
  const keptIds = new Set(kept.map(({ id }) => id));
  const isGone = ({ itemId }: { itemId: string }) => !keptIds.has(itemId);
  await ticketItems.bulkDelete(items.map(({ id }) => id).filter((id) => !keptIds.has(id)));
  await ticketCancels.bulkDelete(cancels.filter(isGone).map(({ id }) => id));
  await ticketSettlements.bulkDelete(
    settlements.filter(isGone).map(({ orderId, itemId }): [string, string] => [orderId, itemId]),
  );
  return new Set(kept.map(({ ticketId }) => ticketId));
}

/**
 * รวมสิ่งที่เปลี่ยนจากเซิร์ฟเวอร์เข้ากับแถวในเครื่องด้วยรหัส แถวที่มีแล้วไม่ถูกทับ (ADR R3-01)
 * คำตอบที่มาช้ากว่าคำตอบอื่นถูกทิ้ง ถ้าแอปปิดระหว่างนี้ ถามใหม่ด้วยเลขเดิมได้ผลเดิม
 */
export function applyTicketChanges(
  database: DeviceDatabase,
  changes: TicketChanges,
  cursor: TicketCursor,
): Promise<void> {
  const { tickets, ticketItems, ticketCancels, ticketSettlements, operations } = database;
  return withLocalErrors(() =>
    database.transaction('rw', ticketTables(database), async () => {
      await database.requireActiveDevice();
      const now = (await database.readState('ticketRev')) ?? 0;
      if (now !== cursor.since && changes.rev <= now) return;
      // ถามทุก 3 วินาที ส่วนใหญ่ไม่มีอะไรเปลี่ยน
      if (!changes.isFull && changes.rev === now) return;

      const before = new Map((await tickets.toArray()).map((ticket) => [ticket.id, ticket]));
      const rows = new Map(before);
      const isOpen = new Map(changes.tickets.map((ticket) => [ticket.id, ticket.isOpen]));
      for (const { isOpen: _isOpen, ...ticket } of changes.tickets) {
        rows.set(ticket.id, { draft: [], bill: null, ...rows.get(ticket.id), ...ticket });
      }

      const known = await ticketItems.bulkGet(changes.items.map(({ id }) => id));
      const added = changes.items.filter((_item, index) => !known[index]).map(toItem);
      await ticketItems.bulkAdd(added);
      const ticketOf = new Map(changes.items.map(({ id, ticketId }) => [id, ticketId]));
      const others = [...changes.cancels, ...changes.settlements]
        .map(({ itemId }) => itemId)
        .filter((id) => !ticketOf.has(id));
      for (const item of await ticketItems.bulkGet([...new Set(others)])) {
        if (item) ticketOf.set(item.id, item.ticketId);
      }
      const ofKnownItem = <Row extends { itemId: string }>(row: Row) => {
        const ticketId = ticketOf.get(row.itemId);
        return ticketId ? { ...row, ticketId } : [];
      };
      await ticketCancels.bulkPut(changes.cancels.flatMap(ofKnownItem));
      await ticketSettlements.bulkPut(changes.settlements.flatMap(ofKnownItem));
      // เจ้าของกดรับรอบที่เคยถูกกักแล้ว
      await operations
        .where('opId')
        .anyOf([...new Set(changes.items.map(({ roundId }) => roundId))])
        .filter(({ result }) => result?.status === 'quarantined')
        .modify({ result: { status: 'applied', errorCode: null } });

      const isClosed = (id: string) => {
        const root = rootIn(rows, id);
        return !(isOpen.get(root?.id ?? id) ?? !changes.isFull);
      };
      mergeUnsent(rows, isOpen);
      const closed = [...rows.keys()].filter(isClosed);
      moveDrafts(rows);
      const left = await deleteClosed(database, closed, cursor);
      for (const id of closed) {
        const ticket = rows.get(id);
        if (!ticket) continue;
        if (left.has(id) || ticket.draft.length > 0) rows.set(id, { ...ticket, claim: null });
        else rows.delete(id);
      }

      await tickets.bulkDelete([...before.keys()].filter((id) => !rows.has(id)));
      await tickets.bulkPut([...rows.values()].filter((row) => before.get(row.id) !== row));
      if (changes.rev !== now) await database.writeState('ticketRev', changes.rev);
    }),
  );
}

/** ใช้บอกว่าโต๊ะของเครื่องอื่นเป็นข้อมูลของเวลาไหน */
export const readTicketsAt = (database: DeviceDatabase): Promise<number | null> =>
  withLocalErrors(() =>
    database.transaction('r', database.state, async () => {
      await database.requireDevice();
      return (await database.readState('ticketsAt')) ?? null;
    }),
  );

export const saveTicketsAt = (database: DeviceDatabase, at: number): Promise<void> =>
  withLocalErrors(() =>
    database.transaction('rw', database.state, async () => {
      await database.requireActiveDevice();
      await database.writeState('ticketsAt', at);
    }),
  );
