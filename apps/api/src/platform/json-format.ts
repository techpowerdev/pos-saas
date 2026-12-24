import { fromJsonNames, toJsonNames } from '@pos/core';
import type { FastifyInstance } from 'fastify';

/** ทุกเส้นทางรับและตอบ JSON ที่ชื่อช่องเป็น snake_case ส่วนโค้ดของเส้นทางใช้ camelCase */
export function registerJsonFormat(app: FastifyInstance): void {
  app.addHook('preValidation', async (request) => {
    request.body = fromJsonNames(request.body);
  });
  app.addHook('preSerialization', async (_request, _reply, payload) => toJsonNames(payload));
}
