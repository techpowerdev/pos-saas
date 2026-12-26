import { type TicketMove, ticketMoveSchema } from '@pos/core';
import type { DeviceDatabase, SentMove, Ticket } from './database.ts';
import { withRemaining } from './ticket-lines.ts';
import { joinDrafts, othersClaim, pendingOf, rootIn } from './ticket-rows.ts';

type Rows = Map<string, Ticket>;
type Place = Pick<TicketMove, 'from' | 'to' | 'into'>;
type MoveContext = {
  /** บิลหลักที่ยังมีรายการไม่จ่าย */
  unpaid: ReadonlySet<string>;
  deviceId: string;
};

/** จำที่เดิมไว้จนเซิร์ฟเวอร์ตอบ ย้ายต่อหลายครั้งยังจำที่แรก */
const withServerPlace = (ticket: Ticket): Ticket => {
  const { tableId, tableName, mergedInto } = ticket;
  const serverPlace = { tableId, tableName, ...(mergedInto !== undefined && { mergedInto }) };
  return { serverPlace, ...ticket };
};

/** กลับไปที่ซึ่งเซิร์ฟเวอร์บอกล่าสุด ก่อนใช้คำตอบใหม่ */
export function undoMoves(rows: Rows): void {
  for (const [id, { serverPlace, ...ticket }] of [...rows]) {
    if (!serverPlace) continue;
    const { mergedInto: _mergedInto, ...unplaced } = ticket;
    rows.set(id, { ...unplaced, ...serverPlace });
  }
}

/** บิลที่ปลายทางตามกติกาเดียวกับเซิร์ฟเวอร์ `undefined` คือไม่มีรายการให้รวมด้วย */
function findTarget(rows: Rows, { to, into }: Place, { unpaid }: MoveContext) {
  const seen = into && rootIn(rows, into.ticketId);
  if (seen && unpaid.has(seen.id)) return seen;
  return [...rows.values()].find(
    (row) => row.tableId === to.id && unpaid.has(row.id) && rootIn(rows, row.id) === row,
  );
}

/**
 * ย้ายหรือรวมในเครื่องแบบเดียวกับที่เซิร์ฟเวอร์จะทำ (ADR R4-01)
 * `false` คือบิลไม่ได้อยู่ที่โต๊ะต้นทาง หรือเครื่องอื่นกำลังคิดเงิน จึงไม่มีอะไรเปลี่ยน
 */
export function placeMove(rows: Rows, ticketId: string, move: Place, context: MoveContext) {
  const root = rootIn(rows, ticketId);
  if (!root || root.tableId !== move.from.id) return false;
  const target = findTarget(rows, move, context);
  if (target === root) return false;
  const { deviceId } = context;
  if (othersClaim(root, deviceId) || (target && othersClaim(target, deviceId))) return false;

  if (target) {
    for (const ticket of [...rows.values()]) {
      if (rootIn(rows, ticket.id)?.id !== root.id || ticket.id === root.id) continue;
      rows.set(ticket.id, { ...withServerPlace(ticket), mergedInto: target.id });
    }
    const merged = { mergedInto: target.id, claim: null, bill: null, draft: [] };
    rows.set(root.id, { ...withServerPlace(root), ...merged });
    const draft = joinDrafts(target.draft, root.draft);
    // ยอดเปลี่ยน ส่วนลดของโต๊ะปลายทางจึงใช้ต่อไม่ได้
    rows.set(target.id, { ...target, bill: null, draft });
    return true;
  }
  const { id: tableId, name: tableName } = move.to;
  let next: Ticket = { ...withServerPlace(root), tableId, tableName };
  // โต๊ะปลายทางที่มีแต่รอบที่ยังไม่สั่งเป็นเรื่องของเครื่องนี้ เซิร์ฟเวอร์เห็นว่าว่าง
  for (const ticket of [...rows.values()]) {
    if (ticket.id === root.id || ticket.tableId !== tableId || ticket.draft.length === 0) continue;
    next = { ...next, bill: null, draft: joinDrafts(ticket.draft, next.draft) };
    rows.set(ticket.id, { ...ticket, draft: [] });
  }
  rows.set(root.id, next);
  return true;
}

/** บิลหลักที่ยังมีรายการไม่จ่าย อ่านจากแถวในเครื่อง */
async function readUnpaid(database: DeviceDatabase, rows: Rows): Promise<Set<string>> {
  const [items, cancels, settlements] = await Promise.all([
    database.ticketItems.toArray(),
    database.ticketCancels.toArray(),
    database.ticketSettlements.toArray(),
  ]);
  return new Set(
    withRemaining(items, cancels, settlements).flatMap(({ ticketId, remainingMilli }) =>
      remainingMilli > 0 ? (rootIn(rows, ticketId)?.id ?? []) : [],
    ),
  );
}

export type WaitingMove = { ticketId: string } & Place;

/**
 * งานย้ายที่คำตอบของเซิร์ฟเวอร์อาจยังไม่รวม เรียงตามที่ทำ
 * `unsentMoves` คืองานที่ยังไม่ส่งตอนถาม และงานหลัง `lastSeq` เกิดหลังถาม
 */
export async function readWaitingMoves(
  database: DeviceDatabase,
  { lastSeq, unsentMoves }: { lastSeq: number; unsentMoves: ReadonlySet<string> },
): Promise<WaitingMove[]> {
  const [pending, asked, newer] = await Promise.all([
    pendingOf(database, 'ticket.move').toArray(),
    database.operations
      .where('opId')
      .anyOf([...unsentMoves])
      .toArray(),
    database.operations.where('seq').above(lastSeq).toArray(),
  ]);
  const moves = new Map(
    [...pending, ...asked, ...newer]
      .filter(({ type, result }) => type === 'ticket.move' && result?.status !== 'quarantined')
      .map((operation) => [operation.seq, operation]),
  );
  return [...moves.values()]
    .sort((a, b) => a.seq - b.seq)
    .flatMap(({ entityId, payload }) => {
      const move = ticketMoveSchema.safeParse(payload).data;
      return move ? { ticketId: entityId, ...move } : [];
    });
}

/** ทำงานย้ายที่ค้างซ้ำบนคำตอบของเซิร์ฟเวอร์ โต๊ะจึงไม่กระโดดกลับระหว่างรอส่ง */
export async function replayMoves(
  database: DeviceDatabase,
  rows: Rows,
  moves: readonly WaitingMove[],
): Promise<void> {
  if (moves.length === 0) return;
  const { deviceId } = await database.requireDevice();
  for (const { ticketId, ...move } of moves) {
    const unpaid = await readUnpaid(database, rows);
    placeMove(rows, ticketId, move, { unpaid, deviceId });
  }
}

/** การย้ายล่าสุดของแต่ละบิลที่ยังไม่รู้ผล หรือไม่มีผลและคนขายยังไม่รับทราบ */
export function addSentMove(rows: Rows, sent: readonly SentMove[], move: SentMove): SentMove[] {
  const rootOf = (id: string) => rootIn(rows, id)?.id;
  return [...sent.filter(({ ticketId }) => rootOf(ticketId) !== rootOf(move.ticketId)), move];
}

/** เรียกเมื่อเซิร์ฟเวอร์รับทุกงานแล้ว เหลือเฉพาะที่ไม่ได้ไปถึงปลายทาง */
export const checkSentMoves = (rows: Rows, sent: readonly SentMove[]): SentMove[] =>
  sent.flatMap((move) => {
    const root = rootIn(rows, move.ticketId);
    if (!root) return [];
    const isThere =
      root.tableId === move.to.id ||
      (move.intoId !== null && root.id === rootIn(rows, move.intoId)?.id);
    return !isThere ? { ...move, isLost: true } : [];
  });
