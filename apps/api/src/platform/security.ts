import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from './errors.ts';

export const contentSecurityPolicy = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** ดูเส้นทางที่จับคู่ได้จริง เพราะ URL ดิบเขียนให้ต่างไปได้ เช่น /%761/ */
const isApi = (request: FastifyRequest) => request.routeOptions.url?.startsWith('/v1/') ?? false;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** หน้าเว็บใช้สคริปต์จากแอปเองเท่านั้น และเว็บอื่นสั่งงานแทนผู้ใช้ไม่ได้ */
export function registerSecurity(app: FastifyInstance, appOrigin: string): void {
  // เว็บอื่นส่ง text/plain ได้โดยเบราว์เซอร์ไม่ถามก่อน จึงรับเฉพาะ JSON
  app.removeContentTypeParser('text/plain');

  app.addHook('onRequest', async (request) => {
    if (SAFE_METHODS.has(request.method) || !isApi(request)) return;
    if (request.headers.origin !== appOrigin) {
      throw new AppError(403, 'wrong_origin', 'คำขอนี้ไม่ได้มาจากแอป กรุณาเปิดแอปใหม่');
    }
  });

  app.addHook('onSend', async (request, reply) => {
    reply.header('content-security-policy', contentSecurityPolicy);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    if (isApi(request)) reply.header('cache-control', 'no-store');
  });
}
