import {
  AUDIT_TOPICS,
  type AuditLog,
  type AuditPage,
  auditQuerySchema,
  fromJsonNames,
} from '@pos/core';
import type { FastifyInstance } from 'fastify';
import type { AccountDeps } from './account.ts';
import { ownerOf } from './identity.ts';
import { parse } from './validate.ts';

const PAGE_SIZE = 50;

type Row = {
  id: string;
  action: string;
  actor: AuditLog['actor'];
  approver: AuditLog['approver'];
  before: AuditLog['before'];
  after: AuditLog['after'];
  occurred_at: Date;
  received_at: Date;
};

export function registerAuditLogs(app: FastifyInstance, { database }: AccountDeps): void {
  app.get('/v1/audit-logs', { config: { access: 'owner' } }, (request) => {
    // Fastify ให้ query เป็น object ชนิดพิเศษ ถ้าไม่คัดลอกก่อน fromJsonNames จะไม่แปลงชื่อช่อง
    const query = parse(auditQuerySchema, fromJsonNames({ ...(request.query as object) }));
    const { from, to, staffId, topic, cursor } = query;
    return database.withShop(ownerOf(request).shopId, async (tx): Promise<AuditPage> => {
      // เวลาของ cursor ให้ฐานข้อมูลอ่านเอง เพราะ Date ของ JavaScript ตัดไมโครวินาทีทิ้ง
      const { rows } = await tx.query<Row>(
        `SELECT l.id, l.action, l.before, l.after, l.occurred_at, l.received_at,
                CASE WHEN a.id IS NOT NULL
                  THEN jsonb_build_object('id', a.id, 'name', a.name) END AS actor,
                CASE WHEN o.id IS NOT NULL
                  THEN jsonb_build_object('id', o.id, 'name', o.name) END AS approver
         FROM pos.audit_logs l
         JOIN pos.shops s ON s.id = l.shop_id
         LEFT JOIN pos.staff a ON a.shop_id = l.shop_id AND a.id = l.actor_staff_id
         LEFT JOIN pos.staff o ON o.shop_id = l.shop_id AND o.id = l.approved_by
         WHERE l.occurred_at >= $1::date::timestamp AT TIME ZONE s.timezone
           AND ($2::date IS NULL
             OR l.occurred_at < ($2::date + 1)::timestamp AT TIME ZONE s.timezone)
           AND ($3::uuid IS NULL OR $3 IN (l.actor_staff_id, l.approved_by))
           AND ($4::text[] IS NULL OR split_part(l.action, '.', 1) = ANY ($4))
           AND ($5::uuid IS NULL OR (l.occurred_at, l.id) <
             (SELECT c.occurred_at, c.id FROM pos.audit_logs c WHERE c.id = $5))
         ORDER BY l.occurred_at DESC, l.id DESC
         LIMIT $6`,
        [
          from,
          to ?? null,
          staffId ?? null,
          topic ? AUDIT_TOPICS[topic] : null,
          cursor ?? null,
          PAGE_SIZE + 1,
        ],
      );
      const entries = rows.slice(0, PAGE_SIZE).map(
        ({ occurred_at: occurredAt, received_at: receivedAt, ...row }): AuditLog => ({
          ...row,
          occurredAt: occurredAt.toISOString(),
          receivedAt: receivedAt.toISOString(),
        }),
      );
      const last = rows.length > PAGE_SIZE ? entries.at(-1) : undefined;
      return { entries, nextCursor: last?.id ?? null };
    });
  });
}
