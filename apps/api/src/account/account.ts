import type { FastifyInstance } from 'fastify';
import type { AuthDatabase, Database } from '../platform/index.ts';
import { registerAuditLogs } from './audit-logs.ts';
import { registerDevices } from './devices.ts';
import { registerAccess } from './identity.ts';
import { registerPromptpay } from './promptpay.ts';
import { createKeyed, type Keyed } from './secrets.ts';
import { registerShopSettings } from './shop-settings.ts';
import { registerShops } from './shops.ts';
import { registerSignIn } from './sign-in.ts';
import type { SendSms } from './sms.ts';
import { registerStaff } from './staff.ts';

export type AccountOptions = {
  database: Database;
  auth: AuthDatabase;
  authSecret: string;
  otpDailyLimit: number;
  sendSms: SendSms;
};

export type AccountDeps = Omit<AccountOptions, 'authSecret'> & {
  keyed: Keyed;
};

/** ต้องเรียกก่อนกลุ่มอื่นเพิ่มเส้นทาง เพราะตัวตรวจสิทธิ์ครอบเฉพาะเส้นทางที่เพิ่มทีหลัง */
export function registerAccount(app: FastifyInstance, options: AccountOptions): void {
  const { authSecret, ...rest } = options;
  const deps: AccountDeps = { ...rest, keyed: createKeyed(authSecret) };
  registerAccess(app, deps);
  registerSignIn(app, deps);
  registerShops(app, deps);
  registerDevices(app, deps);
  registerStaff(app, deps);
  registerShopSettings(app, deps);
  registerPromptpay(app, deps);
  registerAuditLogs(app, deps);
}
