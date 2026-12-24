import { randomUUID } from 'node:crypto';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  type Database,
  loggerOptions,
  registerErrorHandlers,
  registerHealthRoutes,
} from './platform/index.ts';

type AppOptions = {
  database: Database;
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

export function createApp({ database, logLevel, webDir, logStream }: AppOptions): FastifyInstance {
  const logger = loggerOptions(logLevel);
  const app = Fastify({
    logger: logStream ? { ...logger, stream: logStream } : logger,
    genReqId: () => randomUUID(),
  });
  closeConnectionsWhenStopping(app);
  registerErrorHandlers(app);
  registerHealthRoutes(app, database);
  if (webDir) app.register(fastifyStatic, { root: webDir });
  return app;
}
