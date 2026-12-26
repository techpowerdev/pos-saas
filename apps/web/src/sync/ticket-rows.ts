import type { TicketClaim } from '@pos/core';
import { Dexie, type Table } from 'dexie';
import type { CartLine, DeviceDatabase, Ticket, TicketItem } from './database.ts';

/** ตารางทั้งหมดที่ใช้อ่านหรือเขียนโต๊ะ */
export const ticketTables = (database: DeviceDatabase): Table[] => [
  database.state,
  database.tickets,
  database.ticketItems,
  database.ticketCancels,
  database.ticketSettlements,
  database.operations,
];

export const byRound = (a: TicketItem, b: TicketItem) => {
  if (a.orderedAt !== b.orderedAt) return a.orderedAt < b.orderedAt ? -1 : 1;
  // สองเครื่องสั่งในมิลลิวินาทีเดียวกันได้ รายการของแต่ละรอบต้องไม่สลับกัน
  if (a.roundId !== b.roundId) return a.roundId < b.roundId ? -1 : 1;
  return a.position - b.position;
};

/** บิลหลักที่รายการของบิลนี้รวมอยู่ ถ้าไม่มีบิลหลักในเครื่องแล้วให้ถือว่าเป็นบิลหลักเอง */
export function rootIn(rows: ReadonlyMap<string, Ticket>, ticketId: string): Ticket | undefined {
  const ticket = rows.get(ticketId);
  return (ticket?.mergedInto && rows.get(ticket.mergedInto)) || ticket;
}

/** รวมรอบที่ยังไม่สั่งของสองบิล เลขแถวต้องไม่ซ้ำกัน */
export const joinDrafts = (first: readonly CartLine[], second: readonly CartLine[]): CartLine[] =>
  [...first, ...second].map((line, index) => ({ ...line, id: index + 1 }));

/** `null` คือไม่มีใครจอง หรือเครื่องนี้จองเอง */
export const othersClaim = (
  { claim }: Pick<Ticket, 'claim'>,
  deviceId: string,
): TicketClaim | null => (claim && claim.deviceId !== deviceId ? claim : null);

/** งานชนิดหนึ่งที่ยังไม่ส่ง */
export const pendingOf = (database: DeviceDatabase, type: string) =>
  database.operations
    .where('[type+pendingSeq]')
    .between([type, Dexie.minKey], [type, Dexie.maxKey]);
