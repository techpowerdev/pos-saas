import type { FastifyBaseLogger } from 'fastify';

/** ช่องต่อเดียวของผู้ให้บริการ SMS ส่งไม่สำเร็จต้อง throw */
export type SendSms = (phone: string, text: string) => Promise<void>;

/** ตัวส่งจำลอง ระบบไม่ยอมเริ่มด้วยตัวนี้ถ้าไม่ได้รันบนเครื่องตัวเอง */
export const logSms =
  (log: Pick<FastifyBaseLogger, 'info'>): SendSms =>
  async (phone, text) => {
    log.info({ phone, text }, 'simulated sms');
  };

/** ระบบทดลอง ทีมงานอ่านรหัสจาก log ของโฮสต์แล้วบอกผู้ทดลองเอง (ADR T10-02) */
export const trialSms =
  (log: Pick<FastifyBaseLogger, 'info'>): SendSms =>
  async (phone, text) => {
    log.info({ phoneEnding: phone.slice(-4), text }, 'trial sms');
  };
