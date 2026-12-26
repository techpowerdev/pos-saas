import { ticketMoveSchema } from '@pos/core';
import { audit } from '../account/index.ts';
import { lockTickets, moveTicket } from '../restaurant/index.ts';
import { defineHandler, Rejected } from './handler.ts';
import { auditTime } from './time.ts';

/** ย้ายบิลไปอีกโต๊ะ หรือรวมกับบิลที่โต๊ะนั้น ถ้าไม่มีผล ประวัติบอกเหตุผล (ADR R4-01) */
export const moveTicketToTable = defineHandler(
  ticketMoveSchema,
  async (tx, { shopId, deviceId }, operation) => {
    const { entityId: ticketId, occurredAt, payload } = operation;
    const { from, to, into, openedBy, openedAt, movedBy, totalSatang } = payload;
    const { rowCount: hasMover } = await tx.query(
      'SELECT 1 FROM pos.staff WHERE shop_id = $1 AND id = $2',
      [shopId, movedBy],
    );
    if (!hasMover) throw new Rejected('missing_reference', 'movedBy');
    const rev = await lockTickets(tx, shopId);
    const outcome = await moveTicket(tx, {
      ...{ shopId, deviceId, ticketId, rev, from, to, openedBy, openedAt },
      intoId: into?.ticketId ?? null,
    });
    const isMerge = 'skipped' in outcome ? into !== null : outcome.isMerged;
    await audit(tx, {
      shopId,
      deviceId,
      staffId: movedBy,
      action: isMerge ? 'ticket.merge' : 'ticket.move',
      entity: 'ticket',
      entityId: ticketId,
      before: { table_name: from.name },
      after: {
        table_name: 'skipped' in outcome ? to.name : outcome.tableName,
        total_satang: totalSatang,
        ...(into && { into_total_satang: into.totalSatang }),
        ...('skipped' in outcome && { skipped: outcome.skipped }),
      },
      ...(await auditTime(tx, operation, occurredAt)),
    });
  },
);
