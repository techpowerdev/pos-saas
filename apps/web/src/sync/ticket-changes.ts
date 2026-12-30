import type { TicketChanges } from '@pos/core';
import type { DeviceDatabase, Ticket, TicketItem } from './database.ts';
import { withLocalErrors } from './local-error.ts';
import { readLastSaved, resendLeft } from './operations.ts';
import { type OrderedItem, withRemaining } from './ticket-lines.ts';
import { checkSentMoves, readWaitingMoves, replayMoves, undoMoves } from './ticket-move.ts';
import { joinDrafts, pendingOf, rootIn, ticketTables } from './ticket-rows.ts';

/** สิ่งที่เครื่องมีก่อนถาม ใช้บอกว่ารายการไหนที่คำตอบยังไม่รู้จัก */
export type TicketCursor = {
  /** เลขที่ส่งไปถาม 0 คือขอชุดเต็ม */
  since: number;
  /** เลขที่เครื่องมีตอนถาม */
  rev: number;
  /** งานหลังลำดับนี้เกิดหลังถาม */
  lastSeq: number;
  /** รอบที่ยังไม่ส่งตอนถาม */
  unsentRounds: ReadonlySet<string>;
  /** งานย้ายที่ยังไม่ส่งตอนถาม */
  unsentMoves: ReadonlySet<string>;
  /** เซิร์ฟเวอร์ที่ไม่มีงานนี้แล้วไม่ตอบโต๊ะ จนกว่าเครื่องจะส่งงานที่หายกลับไป */
  lastSavedOpId: string | undefined;
};

/** ต้องอ่านก่อนถามเซิร์ฟเวอร์ทุกครั้ง */
export const readTicketCursor = (database: DeviceDatabase): Promise<TicketCursor> =>
  withLocalErrors(() =>
    database.transaction('r', database.state, database.operations, async () => {
      await database.requireActiveDevice();
      const unsent = await pendingOf(database, 'ticket.order').toArray();
      const moves = await pendingOf(database, 'ticket.move').toArray();
      const rev = (await database.readState('ticketRev')) ?? 0;
      // ชุดเต็มตอบได้แน่เมื่อทุกรอบและทุกการย้ายถึงเซิร์ฟเวอร์แล้วเท่านั้น
      const isAllSent = unsent.length === 0 && moves.length === 0;
      const isFull = isAllSent && (await database.readState('ticketRecheck'));
      return {
        since: isFull ? 0 : rev,
        rev,
        lastSeq: (await database.readState('lastSeq')) ?? 0,
        unsentRounds: new Set(unsent.map(({ opId }) => opId)),
        unsentMoves: new Set(moves.map(({ opId }) => opId)),
        lastSavedOpId: await readLastSaved(database),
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
    rows.set(root.id, { ...root, draft: joinDrafts(root.draft, ticket.draft) });
    rows.set(ticket.id, { ...ticket, draft: [] });
  }
}

/** โต๊ะที่เปิดจากเครื่องนี้และยังไม่ถึงเซิร์ฟเวอร์ รวมกับบิลที่โต๊ะนั้นมีอยู่แล้วแบบเดียวกับที่เซิร์ฟเวอร์จะทำ */
function mergeUnsent(
  rows: Map<string, Ticket>,
  isOpen: ReadonlyMap<string, boolean>,
  /** บิลที่กำลังย้ายออก ลูกค้าใหม่ของโต๊ะเดิมต้องไม่รวมด้วย */
  leaving: ReadonlySet<string>,
): void {
  const mainOf = new Map<string, string>();
  for (const { id, tableId, mergedInto } of rows.values()) {
    if (leaving.has(id)) continue;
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

type Left = {
  /** บิลที่ยังเหลือรายการ */
  ticketIds: ReadonlySet<string>;
  /** เก็บไว้เพราะไม่รู้ว่าเซิร์ฟเวอร์รับไปแล้วหรือยัง */
  isUnsure: boolean;
};

/** ลบรายการของบิลที่จบแล้ว ยกเว้นที่เซิร์ฟเวอร์อาจยังไม่รู้จัก */
async function deleteClosed(
  database: DeviceDatabase,
  ticketIds: readonly string[],
  cursor: TicketCursor,
): Promise<Left> {
  const { ticketItems, ticketCancels, ticketSettlements, operations } = database;
  const items = await ticketItems.where('ticketId').anyOf(ticketIds).toArray();
  if (items.length === 0) return { ticketIds: new Set(), isUnsure: false };
  const cancels = await ticketCancels.where('ticketId').anyOf(ticketIds).toArray();
  const settlements = await ticketSettlements.where('ticketId').anyOf(ticketIds).toArray();
  const rounds = [...new Set(items.map(({ roundId }) => roundId))];
  const orders = new Map(
    (await operations.where('opId').anyOf(rounds).toArray()).map((order) => [order.opId, order]),
  );
  const isUnsure = ({ roundId }: OrderedItem) => {
    const order = orders.get(roundId);
    if (!order || order.result?.status === 'quarantined') return false;
    const isNewer = order.seq > cursor.lastSeq || cursor.unsentRounds.has(roundId);
    return isNewer || order.pendingSeq !== undefined;
  };
  const isKept = (item: OrderedItem) => {
    // รอบที่ถูกกักยังไม่เข้าโต๊ะบนเซิร์ฟเวอร์ ถ้าลบ จะไม่มีใครเก็บเงินรายการนั้น
    const isHeldBack = orders.get(item.roundId)?.result?.status === 'quarantined';
    return isUnsure(item) || (isHeldBack && item.remainingMilli > 0);
  };
  const kept = withRemaining(items, cancels, settlements).filter(isKept);
  const keptIds = new Set(kept.map(({ id }) => id));
  const isGone = ({ itemId }: { itemId: string }) => !keptIds.has(itemId);
  await ticketItems.bulkDelete(items.map(({ id }) => id).filter((id) => !keptIds.has(id)));
  await ticketCancels.bulkDelete(cancels.filter(isGone).map(({ id }) => id));
  await ticketSettlements.bulkDelete(
    settlements.filter(isGone).map(({ orderId, itemId }): [string, string] => [orderId, itemId]),
  );
  return {
    ticketIds: new Set(kept.map(({ ticketId }) => ticketId)),
    isUnsure: kept.some(isUnsure),
  };
}

async function noteLostMoves(database: DeviceDatabase, rows: Map<string, Ticket>): Promise<void> {
  const sent = await database.readState('sentMoves');
  if (!sent) return;
  const lost = checkSentMoves(rows, sent);
  if (lost.length > 0) await database.writeState('sentMoves', lost);
  else await database.state.delete('sentMoves');
}

/**
 * รวมสิ่งที่เปลี่ยนจากเซิร์ฟเวอร์เข้ากับแถวในเครื่องด้วยรหัส แถวที่มีแล้วไม่ถูกทับ (ADR R3-01)
 * คำตอบที่มาช้ากว่าคำตอบอื่นถูกทิ้ง ถ้าแอปปิดระหว่างนี้ ถามใหม่ด้วยเลขเดิมได้ผลเดิม
 * คืนเท็จเมื่อใช้คำตอบนี้ไม่ได้ เพราะเซิร์ฟเวอร์ยังได้งานที่หายไม่ครบ โต๊ะที่จ่ายแล้วจึงอาจดูเหมือนยังไม่จ่าย
 */
export function applyTicketChanges(
  database: DeviceDatabase,
  changes: TicketChanges,
  cursor: TicketCursor,
): Promise<boolean> {
  const { tickets, ticketItems, ticketCancels, ticketSettlements, operations } = database;
  return withLocalErrors(() =>
    database.transaction('rw', ticketTables(database), async () => {
      await database.requireActiveDevice();
      if ((await resendLeft(database)) > 0) return false;
      const now = (await database.readState('ticketRev')) ?? 0;
      if (now !== cursor.rev && changes.rev <= now) return true;
      // ถามทุก 3 วินาที ส่วนใหญ่ไม่มีอะไรเปลี่ยน
      if (!changes.isFull && changes.rev === now) return true;

      const before = new Map((await tickets.toArray()).map((ticket) => [ticket.id, ticket]));
      const rows = new Map(before);
      const moves = await readWaitingMoves(database, cursor);
      const leaving = new Set(moves.map(({ ticketId }) => ticketId));
      undoMoves(rows);
      const isOpen = new Map(changes.tickets.map((ticket) => [ticket.id, ticket.isOpen]));
      for (const { isOpen: _isOpen, ...ticket } of changes.tickets) {
        rows.set(ticket.id, { draft: [], bill: null, ...rows.get(ticket.id), ...ticket });
      }
      for (const id of [...leaving]) {
        const root = rootIn(rows, id);
        if (root) leaving.add(root.id);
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
      mergeUnsent(rows, isOpen, leaving);
      const closed = [...rows.keys()].filter(isClosed);
      moveDrafts(rows);
      const left = await deleteClosed(database, closed, cursor);
      for (const id of closed) {
        const ticket = rows.get(id);
        if (!ticket) continue;
        const { mergedInto: _mergedInto, ...draftOnly } = ticket;
        if (left.ticketIds.has(id)) rows.set(id, { ...ticket, claim: null });
        // เหลือแต่รอบที่ยังไม่สั่ง จึงเหมือนโต๊ะที่เพิ่งเปิดในเครื่องนี้
        else if (ticket.draft.length > 0) rows.set(id, { ...draftOnly, claim: null });
        else rows.delete(id);
      }
      mergeUnsent(rows, isOpen, leaving);
      moveDrafts(rows);
      await replayMoves(database, rows, moves);

      await tickets.bulkDelete([...before.keys()].filter((id) => !rows.has(id)));
      await tickets.bulkPut([...rows.values()].filter((row) => before.get(row.id) !== row));
      if (changes.rev !== now) await database.writeState('ticketRev', changes.rev);
      // คำตอบถัดไปไม่พูดถึงบิลนี้อีก ถ้าไม่ถามใหม่ รายการที่เครื่องอื่นคิดเงินแล้วจะค้างและถูกเก็บเงินซ้ำ
      const hasWaiting = left.isUnsure || moves.length > 0;
      if (hasWaiting) await database.writeState('ticketRecheck', true);
      else if (changes.isFull) await database.state.delete('ticketRecheck');
      if (changes.isFull && !hasWaiting) await noteLostMoves(database, rows);
      return true;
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
