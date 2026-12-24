import type { FastifyBaseLogger } from 'fastify';

/** ช่องต่อเดียวของผู้ให้บริการ SMS ส่งไม่สำเร็จต้อง throw */
export type SendSms = (phone: string, text: string) => Promise<void>;

/** ตัวส่งจำลอง ระบบไม่ยอมเริ่มด้วยตัวนี้ถ้าไม่ได้รันบนเครื่องตัวเอง */
export const logSms =
  (log: Pick<FastifyBaseLogger, 'info'>): SendSms =>
  async (phone, text) => {
    log.info({ phone, text }, 'simulated sms');
  };
