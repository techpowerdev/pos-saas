import type { FastifyInstance } from 'fastify';
import type { AuthDatabase, BillingDatabase, Database } from '../platform/index.ts';
import { registerAuditLogs } from './audit-logs.ts';
import { registerDevices } from './devices.ts';
import { registerIdCardName } from './id-card-name.ts';
import { registerAccess } from './identity.ts';
import { registerLegal } from './legal.ts';
import { type MembershipOffer, registerMembership } from './membership.ts';
import { registerOperator } from './operator.ts';
import { registerOperatorRecoveries } from './operator-recovery.ts';
import { registerOwnerPhone } from './owner-phone.ts';
import { registerPromptpay } from './promptpay.ts';
import { registerRecoveries } from './recovery.ts';
import { createKeyed, type Keyed } from './secrets.ts';
import { registerShopName } from './shop-name.ts';
import { registerShopSettings } from './shop-settings.ts';
import { registerShopSetup } from './shop-setup.ts';
import { registerShops } from './shops.ts';
import { registerSignIn } from './sign-in.ts';
import type { SendSms } from './sms.ts';
import { registerStaff } from './staff.ts';
import { registerTaxProfile } from './tax-profile.ts';

export type AccountOptions = {
  database: Database;
  auth: AuthDatabase;
  billing: BillingDatabase;
  authSecret: string;
  otpDailyLimit: number;
  sendSms: SendSms;
  /** เบอร์แบบ +66 ที่ขอรหัสได้ในระบบทดลอง `null` คือทุกเบอร์ */
  trialPhones: readonly string[] | null;
  /** เบอร์แบบ +66 ของทีมงานที่ยืนยันค่าสมาชิกได้ */
  operatorPhones: readonly string[];
  trialDays: number;
  /** `null` คือยังไม่เปิดรับจ่ายในแอป */
  membershipOffer: MembershipOffer | null;
  /** ต้องประกาศข้อตกลงก่อนจึงรับสมัคร */
  signupNeedsLegal: boolean;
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
  registerOwnerPhone(app, deps);
  registerIdCardName(app, deps);
  registerRecoveries(app, deps);
  registerShops(app, deps);
  registerDevices(app, deps);
  registerStaff(app, deps);
  registerShopName(app, deps);
  registerShopSettings(app, deps);
  registerShopSetup(app, deps);
  registerPromptpay(app, deps);
  registerTaxProfile(app, deps);
  registerAuditLogs(app, deps);
  registerMembership(app, deps);
  registerOperator(app, deps);
  registerOperatorRecoveries(app, deps);
  registerLegal(app, deps);
}
