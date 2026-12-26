import type { Transaction } from 'dexie';
import type { Ticket, TicketCancel, TicketItem } from './database.ts';
import { withRemaining } from './ticket-lines.ts';
import { newTicketOrder } from './ticket-operation.ts';

/**
 * โต๊ะที่เปิดค้างก่อนอัปเดตแอปยังไม่เคยขึ้นเซิร์ฟเวอร์ จึงสร้างงานสั่งให้ทุกรอบ
 * ทำพร้อมการปรับโครงฐาน จึงเกิดครั้งเดียวและก่อนการสั่งหรือยกเลิกใด ๆ ของรุ่นนี้
 * ส่งเฉพาะจำนวนที่เหลือ เพราะการยกเลิกก่อนหน้านั้นลงประวัติไปแล้ว
 */
export async function shareOldTickets(transaction: Transaction): Promise<void> {
  const state = transaction.table('state');
  if (await state.get('replacedBy')) return;
  const tickets: Ticket[] = await transaction.table('tickets').toArray();
  const items: TicketItem[] = await transaction.table('ticketItems').toArray();
  const cancels: TicketCancel[] = await transaction.table('ticketCancels').toArray();
  const products = await transaction
    .table<{ id: string; trackStock: boolean }>('products')
    .bulkGet([...new Set(items.map(({ line }) => line.productId))]);
  const tracked = new Set(products.flatMap((product) => (product?.trackStock ? product.id : [])));
  const left = withRemaining(items, cancels)
    .filter(({ remainingMilli }) => remainingMilli > 0)
    .sort((a, b) =>
      a.orderedAt === b.orderedAt ? a.position - b.position : a.orderedAt < b.orderedAt ? -1 : 1,
    )
    .map(({ remainingMilli, line, ...item }): TicketItem => {
      const trackStock = line.trackStock ?? tracked.has(line.productId);
      return { ...item, line: { ...line, qtyMilli: remainingMilli, trackStock } };
    });
  const rounds = new Map<string, [TicketItem, ...TicketItem[]]>();
  for (const item of left) {
    const round = rounds.get(item.roundId);
    if (round) round.push(item);
    else rounds.set(item.roundId, [item]);
  }
  let seq: number = (await state.get('lastSeq'))?.value ?? 0;
  for (const round of rounds.values()) {
    const ticket = tickets.find(({ id }) => id === round[0].ticketId);
    if (!ticket) continue;
    seq += 1;
    const operation = newTicketOrder({ ...ticket, ticketId: ticket.id }, round);
    await transaction.table('operations').add({ ...operation, seq, pendingSeq: seq });
  }
  await state.put({ key: 'lastSeq', value: seq });
}
