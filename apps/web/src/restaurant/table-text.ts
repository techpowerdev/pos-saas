import { formatQuantity } from '@pos/core';
import type { CartLine, OpenTicket } from '../sync/index.ts';

const MINUTE_MS = 60_000;

/** เช่น "35 นาที" หรือ "1 ชม. 5 นาที" นาฬิกาที่ถูกหมุนย้อนไม่ทำให้ติดลบ */
export function sittingText(openedAt: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(openedAt)) / MINUTE_MS));
  const hours = Math.floor(minutes / 60);
  return hours === 0 ? `${minutes} นาที` : `${hours} ชม. ${minutes % 60} นาที`;
}

export type TableStatus = 'free' | 'seated' | 'unsent' | 'paying' | 'claimed';
export const STATUS_NAMES: Record<TableStatus, string> = {
  free: 'ว่าง',
  seated: 'มีลูกค้า',
  unsent: 'ยังไม่สั่ง',
  paying: 'กำลังคิดเงิน',
  claimed: 'กำลังคิดเงิน',
};

/** เครื่องอื่นคิดเงินอยู่สำคัญที่สุด เพราะทำอะไรกับโต๊ะไม่ได้ รองลงมาคือรอบที่ครัวยังไม่รู้ */
export function statusOf(ticket: Pick<OpenTicket, 'draft' | 'bill' | 'claim'> | null): TableStatus {
  if (!ticket) return 'free';
  if (ticket.claim) return 'claimed';
  if (ticket.draft.length > 0) return 'unsent';
  return ticket.bill ? 'paying' : 'seated';
}

/** เช่น "2" หรือ "0.85 กก." */
export const amountText = (line: Pick<CartLine, 'sellBy' | 'unitName'>, qtyMilli: number) =>
  `${formatQuantity(qtyMilli)}${line.sellBy === 'weight' ? ` ${line.unitName}` : ''}`;

export const optionsText = ({ modifiers = [] }: Pick<CartLine, 'modifiers'>) =>
  modifiers.map(({ name }) => name).join(', ');
