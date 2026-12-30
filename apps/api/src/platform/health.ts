import type { ApiError } from '@pos/core';
import type { FastifyInstance } from 'fastify';

export function registerHealthRoutes(
  app: FastifyInstance,
  databases: { ping(): Promise<void> }[],
  commit: string | undefined,
): void {
  // ไม่แตะฐานข้อมูล เพื่อไม่ให้โฮสต์รีสตาร์ต API ซ้ำ ๆ ตอนที่ปัญหาอยู่ที่ฐานข้อมูล
  app.get('/healthz', async () => ({ status: 'ok', commit }));

  app.get('/readyz', async (request, reply) => {
    try {
      await Promise.all(databases.map((database) => database.ping()));
      return { status: 'ok' };
    } catch (error) {
      request.log.warn({ err: error }, 'database is not usable');
      const body: ApiError = {
        code: 'database_unavailable',
        message: 'ต่อฐานข้อมูลไม่ได้',
        requestId: request.id,
      };
      return reply.status(503).send(body);
    }
  });
}
