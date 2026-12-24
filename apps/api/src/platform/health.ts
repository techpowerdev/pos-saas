import type { ApiError } from '@pos/core';
import type { FastifyInstance } from 'fastify';
import type { Database } from './database.ts';

export function registerHealthRoutes(app: FastifyInstance, database: Database): void {
  // ไม่แตะฐานข้อมูล เพื่อไม่ให้โฮสต์รีสตาร์ต API ซ้ำ ๆ ตอนที่ปัญหาอยู่ที่ฐานข้อมูล
  app.get('/healthz', async () => ({ status: 'ok' }));

  app.get('/readyz', async (request, reply) => {
    try {
      await database.query('SELECT 1');
      return { status: 'ok' };
    } catch (error) {
      request.log.warn({ err: error }, 'database is not reachable');
      const body: ApiError = {
        code: 'database_unavailable',
        message: 'ต่อฐานข้อมูลไม่ได้',
        request_id: request.id,
      };
      return reply.status(503).send(body);
    }
  });
}
