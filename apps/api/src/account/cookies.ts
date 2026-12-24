import type { FastifyReply, FastifyRequest } from 'fastify';

/** __Host- ทำให้เบราว์เซอร์ยอมรับเฉพาะคุกกี้ที่มาจากโดเมนนี้ผ่าน HTTPS */
const COOKIE_NAMES = {
  device: '__Host-pos_device',
  session: '__Host-pos_session',
  /** เบราว์เซอร์ที่เคยยืนยันเบอร์นี้แล้ว ไม่ให้สิทธิ์ใด แค่มีโควตารหัส SMS แยกจากคนอื่น */
  known: '__Host-pos_known',
};
type CookieName = keyof typeof COOKIE_NAMES;

export function readCookie(request: FastifyRequest, name: CookieName): string | undefined {
  for (const part of request.headers.cookie?.split(';') ?? []) {
    const [key, value] = part.trim().split('=', 2);
    if (key === COOKIE_NAMES[name] && value) return value;
  }
  return undefined;
}

export function setCookie(
  reply: FastifyReply,
  name: CookieName,
  value: string,
  maxAgeSeconds: number,
): void {
  // Fastify รวม set-cookie หลายครั้งให้เอง ไม่ทับกัน
  reply.header(
    'set-cookie',
    `${COOKIE_NAMES[name]}=${value}; Path=/; Max-Age=${maxAgeSeconds}; Secure; HttpOnly; SameSite=Strict`,
  );
}

export const clearCookie = (reply: FastifyReply, name: CookieName) => setCookie(reply, name, '', 0);
