import type { ApiError } from '@pos/core';
import type { FastifyError, FastifyInstance } from 'fastify';

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) => {
    const body: ApiError = {
      code: 'not_found',
      message: 'ไม่พบสิ่งที่เรียก',
      request_id: request.id,
    };
    return reply.status(404).send(body);
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const status = error.statusCode ?? 500;
    const isClientError = status >= 400 && status < 500;
    if (!isClientError) request.log.error({ err: error }, 'request failed');
    // ข้อความเดิมของ error อาจบอกโครงระบบ จึงไม่ส่งกลับไป ให้ใช้ request_id ค้นใน log
    const body: ApiError = isClientError
      ? { code: 'bad_request', message: 'ข้อมูลที่ส่งมาไม่ถูกต้อง', request_id: request.id }
      : { code: 'internal', message: 'ระบบขัดข้อง กรุณาลองใหม่อีกครั้ง', request_id: request.id };
    return reply.status(isClientError ? status : 500).send(body);
  });
}
