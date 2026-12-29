import type { MembershipOffer } from './account/index.ts';
import { createApp } from './app.ts';
import {
  type Config,
  createAuthDatabase,
  createBillingDatabase,
  createDatabase,
  loadConfig,
  shutdownOnSignal,
} from './platform/index.ts';

/** ค่าทั้งสี่ตั้งครบหรือไม่ตั้งเลย ตรวจแล้วตอนอ่านค่า */
function membershipOffer(config: Config): MembershipOffer | null {
  const {
    MEMBERSHIP_MONTH_SATANG: month,
    MEMBERSHIP_YEAR_SATANG: year,
    MEMBERSHIP_PROMPTPAY_ID: promptpayId,
    MEMBERSHIP_PAYEE_NAME: payeeName,
  } = config;
  if (!month || !year || !promptpayId || !payeeName) return null;
  return { promptpayId, payeeName, amounts: { month, year } };
}

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const onIdleError = (error: Error) =>
    app.log.error({ err: error }, 'idle database connection failed');
  const database = createDatabase(config.DATABASE_URL, onIdleError);
  const auth = createAuthDatabase(config.AUTH_DATABASE_URL, onIdleError);
  const billing = createBillingDatabase(config.BILLING_DATABASE_URL, onIdleError);
  const app = createApp({
    database,
    auth,
    billing,
    authSecret: config.AUTH_SECRET,
    appOrigin: config.APP_ORIGIN,
    otpDailyLimit: config.OTP_DAILY_LIMIT,
    operatorPhones: config.OPERATOR_PHONES,
    trialDays: config.TRIAL_DAYS,
    membershipOffer: membershipOffer(config),
    trialPhones: config.SMS_PROVIDER === 'trial' ? config.TRIAL_PHONES : undefined,
    trustedProxies: config.TRUSTED_PROXIES,
    frontProxyKey: config.FRONT_PROXY_KEY,
    commit: config.COMMIT_VARIABLE && process.env[config.COMMIT_VARIABLE],
    logLevel: config.LOG_LEVEL,
    webDir: config.WEB_DIR,
  });

  shutdownOnSignal({
    timeoutMs: config.SHUTDOWN_TIMEOUT_MS,
    onError: (error) => app.log.error({ err: error }, 'shutdown failed'),
    close: async () => {
      await app.close();
      await Promise.all([database.close(), auth.close(), billing.close()]);
    },
  });

  const knowsClientIp = config.TRUSTED_PROXIES || config.FRONT_PROXY_KEY;
  if (!knowsClientIp && !config.APP_ORIGIN.startsWith('http://localhost')) {
    app.log.warn('TRUSTED_PROXIES is not set: users behind a proxy share one rate limit');
  }
  await app.listen({ host: config.HOST, port: config.PORT });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'เริ่มระบบไม่สำเร็จ');
  process.exit(1);
});
