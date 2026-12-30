import { randomUUID } from 'node:crypto';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  type AccountOptions,
  logSms,
  registerAccount,
  type SendSms,
  trialSms,
} from './account/index.ts';
import { registerCatalog } from './catalog/index.ts';
import {
  isLocalOrigin,
  loggerOptions,
  registerErrorHandlers,
  registerFrontProxy,
  registerHealthRoutes,
  registerJsonFormat,
  registerSecurity,
} from './platform/index.ts';
import { registerTables, registerTickets } from './restaurant/index.ts';
import { registerReports } from './shift-report/index.ts';
import { registerSync, requireSaved } from './sync/index.ts';

type AppOptions = Omit<AccountOptions, 'sendSms' | 'signupNeedsLegal' | 'trialPhones'> & {
  /** ถ้าไม่ระบุจะใช้ตัวส่งจำลองที่พิมพ์ออก log */
  sendSms?: SendSms | undefined;
  /** ตั้งเฉพาะระบบทดลอง */
  trialPhones?: readonly string[] | undefined;
  appOrigin: string;
  trustedProxies?: string | undefined;
  frontProxyKey?: string | undefined;
  commit?: string | undefined;
  logLevel: string;
  webDir?: string | undefined;
  /** ปลายทางของ log ใช้ในชุดทดสอบ */
  logStream?: { write: (line: string) => void };
};

/**
 * ระหว่างปิดระบบ ให้เบราว์เซอร์วางสายหลังได้คำตอบ
 * ไม่อย่างนั้นการเชื่อมต่อแบบ keep-alive จะค้างไว้จนหมดเวลา และโฮสต์ต้องบังคับปิด
 */
function closeConnectionsWhenStopping(app: FastifyInstance): void {
  let stopping = false;
  app.addHook('preClose', async () => {
    stopping = true;
  });
  app.addHook('onSend', async (_request, reply) => {
    if (stopping) reply.header('connection', 'close');
  });
}

export function createApp(options: AppOptions): FastifyInstance {
  const {
    appOrigin,
    commit,
    frontProxyKey,
    logLevel,
    logStream,
    sendSms,
    trialPhones,
    trustedProxies,
    webDir,
    ...account
  } = options;
  const logger = loggerOptions(logLevel);
  const app = Fastify({
    logger: logStream ? { ...logger, stream: logStream } : logger,
    genReqId: () => randomUUID(),
    trustProxy: trustedProxies || false,
  });
  closeConnectionsWhenStopping(app);
  registerJsonFormat(app);
  registerErrorHandlers(app);
  registerFrontProxy(app, frontProxyKey);
  registerSecurity(app, appOrigin);
  registerHealthRoutes(app, [account.database, account.auth, account.billing], commit);
  registerAccount(app, {
    ...account,
    sendSms: sendSms ?? (trialPhones ? trialSms : logSms)(app.log),
    trialPhones: trialPhones ?? null,
    signupNeedsLegal: !isLocalOrigin(appOrigin),
  });
  registerSync(app, account.database);
  registerCatalog(app, account.database);
  registerTables(app, account.database);
  registerTickets(app, account.database, requireSaved);
  registerReports(app, account.database);
  if (webDir) app.register(fastifyStatic, { root: webDir });
  return app;
}
