import type { CashMove } from '@pos/core';

/** สิ่งที่คนขายกรอก รหัสกำหนดครั้งเดียว สั่งซ้ำแล้วจึงได้รายการเดียว */
export type CashMoveRequest = Omit<CashMove, 'afterCount'> & {
  opId: string;
  movementId: string;
  /** แบบ ISO 8601 */
  occurredAt: string;
};

/** งาน `cash.move` ของรายการที่กรอก */
export function newCashMove(request: CashMoveRequest, afterCount: boolean) {
  const { opId, movementId, occurredAt, ...values } = request;
  const { shiftId, staffId, kind, amountSatang, reason, note } = values;
  const payload: CashMove = { shiftId, staffId, kind, amountSatang, reason, note, afterCount };
  return { opId, type: 'cash.move', entityId: movementId, occurredAt, payload };
}
