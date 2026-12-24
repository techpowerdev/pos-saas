import { fromJsonNames, toJsonNames } from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { AppError } from './errors.ts';

/** ทุกเส้นทางรับและตอบ JSON ที่ชื่อช่องเป็น snake_case ส่วนโค้ดของเส้นทางใช้ camelCase */
export function registerJsonFormat(app: FastifyInstance): void {
  app.addHook('preValidation', async (request) => {
    try {
      request.body = fromJsonNames(request.body);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new AppError(400, 'bad_request', 'ข้อมูลที่ส่งมาไม่ถูกต้อง');
    }
  });
  app.addHook('preSerialization', async (_request, _reply, payload) => toJsonNames(payload));
}
