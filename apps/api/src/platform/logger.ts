import type { FastifyRequest } from 'fastify';

/**
 * log ต้องไม่มีข้อมูลลูกค้า จึงเลือกเฉพาะช่องที่ปลอดภัยแทนค่าเริ่มต้นของ Fastify:
 * ไม่เก็บ URL จริง (อาจมีเบอร์โทรใน query) และไม่เก็บ `detail` ของ PostgreSQL (มีค่าในแถวที่ผิด)
 */
export function loggerOptions(level: string) {
  return {
    level,
    serializers: {
      req: (request: FastifyRequest) => ({
        method: request.method,
        route: request.routeOptions?.url ?? 'unmatched',
      }),
      res: (reply: { statusCode?: number }) => ({ statusCode: reply.statusCode ?? 0 }),
      err: (error: Error & { code?: string }) => ({
        type: error.name,
        message: error.message,
        code: error.code,
        stack: error.stack ?? '',
      }),
    },
  };
}
