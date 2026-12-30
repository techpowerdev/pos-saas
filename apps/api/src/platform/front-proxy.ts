import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { AppError } from './errors.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** IP ของผู้ใช้ ใช้แทน `ip` เสมอ เพราะ `ip` อาจเป็นของตัวส่งต่อ */
    clientIp: string;
  }
}

const digest = (text: string) => createHash('sha256').update(text).digest();

/**
 * เมื่อตั้งกุญแจ รับเฉพาะคำขอที่มาทางตัวส่งต่อของเรา (ADR T10-01)
 * ต้องเรียกก่อนลงทะเบียนอย่างอื่น เพราะครอบเฉพาะเส้นทางที่เพิ่มทีหลัง
 */
export function registerFrontProxy(app: FastifyInstance, key: string | undefined): void {
  const expected = key === undefined ? undefined : digest(key);
  app.decorateRequest('clientIp', '');
  app.addHook('onRequest', async (request) => {
    request.clientIp = request.ip;
    // โฮสต์ตรวจสถานะโดยตรง ไม่ผ่านตัวส่งต่อ
    if (!expected || request.routeOptions.url === '/healthz') return;
    const { 'x-pos-proxy-key': sent, 'x-pos-client-ip': ip } = request.headers;
    const trusted = typeof sent === 'string' && timingSafeEqual(digest(sent), expected);
    if (!trusted || typeof ip !== 'string' || !isIP(ip)) {
      throw new AppError(403, 'wrong_address', 'กรุณาเปิดแอปจากที่อยู่ของแอป');
    }
    request.clientIp = ip;
  });
}
