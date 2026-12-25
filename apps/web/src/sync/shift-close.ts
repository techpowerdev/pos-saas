import type { ShiftClose } from '@pos/core';

/** สิ่งที่คนขายเห็นตอนกดปิดกะ รหัสกำหนดครั้งเดียว สั่งซ้ำแล้วจึงได้การปิดครั้งเดียว */
export type ShiftClosing = Pick<
  ShiftClose,
  'closedBy' | 'closedAt' | 'countedSatang' | 'expectedSatang' | 'reason'
> & { opId: string; shiftId: string };

/** งาน `shift.close` ของการปิดกะและการนับที่จอแสดง */
export function newShiftClose(
  closing: ShiftClosing,
  count: Pick<ShiftClose, 'countTimes' | 'firstCountedSatang' | 'firstExpectedSatang'>,
) {
  const { opId, shiftId, closedBy, closedAt, countedSatang, expectedSatang, reason } = closing;
  const { countTimes, firstCountedSatang, firstExpectedSatang } = count;
  const payload: ShiftClose = {
    closedBy,
    closedAt,
    countedSatang,
    expectedSatang,
    reason,
    countTimes,
    firstCountedSatang,
    firstExpectedSatang,
  };
  return { opId, type: 'shift.close', entityId: shiftId, occurredAt: closedAt, payload };
}
