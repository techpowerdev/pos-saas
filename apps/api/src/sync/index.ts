import { pushRequestSchema } from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { anyDeviceOf, deviceOf, parse } from '../account/index.ts';
import type { Database } from '../platform/index.ts';
import { pull } from './pull.ts';
import { push } from './push.ts';

/** คำขอที่ใหญ่กว่านี้เครื่องต้องแบ่งส่ง */
const PUSH_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

const pullQuerySchema = z.object({
  from: z.string().regex(/^\d+$/).transform(Number).pipe(z.int()),
});

export function registerSync(app: FastifyInstance, database: Database): void {
  app.post(
    '/v1/sync/push',
    { config: { access: 'device-any' }, bodyLimit: PUSH_BODY_LIMIT_BYTES },
    async (request) =>
      push(database, anyDeviceOf(request), parse(pushRequestSchema, request.body), {
        onInternalError: (error, { opId, type }) =>
          request.log.error({ err: error, opId, type }, 'operation quarantined'),
        onInterrupted: (error) => request.log.error({ err: error }, 'push interrupted'),
      }),
  );

  app.get('/v1/sync/pull', { config: { access: 'device' } }, async (request) =>
    pull(database, deviceOf(request), parse(pullQuerySchema, request.query).from),
  );
}
