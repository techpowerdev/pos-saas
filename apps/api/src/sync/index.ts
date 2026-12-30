import {
  acceptRevokedSchema,
  billLookupQuerySchema,
  pushRequestSchema,
  quarantineQuerySchema,
  resolveQuarantineSchema,
} from '@pos/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { anyDeviceOf, deviceOf, ownerOf, parse, parseQuery } from '../account/index.ts';
import type { Database } from '../platform/index.ts';
import { lookUpBill } from './bill-lookup.ts';
import { pull } from './pull.ts';
import { push } from './push.ts';
import { listQuarantine, readDetail } from './quarantine-list.ts';
import { acceptRevoked, resolveQuarantined } from './quarantine-resolve.ts';
import type { OnInternalError } from './receive.ts';
import { pullStock } from './stock-pull.ts';

export { requireSaved } from './lost-operations.ts';
export { readQuarantineTotals } from './quarantine-list.ts';

/** คำขอที่ใหญ่กว่านี้เครื่องต้องแบ่งส่ง */
const PUSH_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

const pullQuerySchema = z.object({
  from: z.string().regex(/^\d+$/).transform(Number).pipe(z.int()),
});

const idParamsSchema = z.object({ id: z.uuid() });

const reportInternalError =
  (request: FastifyRequest): OnInternalError =>
  (error, { opId, type }) =>
    request.log.error({ err: error, opId, type }, 'operation quarantined');
const stockQuerySchema = z.object({ since: z.iso.datetime({ offset: true }).optional() });

export function registerSync(app: FastifyInstance, database: Database): void {
  app.post(
    '/v1/sync/push',
    { config: { access: 'device-any' }, bodyLimit: PUSH_BODY_LIMIT_BYTES },
    async (request) =>
      push(database, anyDeviceOf(request), parse(pushRequestSchema, request.body), {
        onInternalError: reportInternalError(request),
        onInterrupted: (error) => request.log.error({ err: error }, 'push interrupted'),
        onLimited: (deviceId) => request.log.warn({ deviceId }, 'device send limit reached'),
        onLost: (deviceId, missing) =>
          request.log.warn({ deviceId, missing }, 'saved operations are missing'),
        onReleaseFailed: (error) =>
          request.log.error({ err: error }, 'waiting operations not rechecked'),
      }),
  );

  app.get('/v1/sync/pull', { config: { access: 'device' } }, async (request) =>
    pull(database, deviceOf(request), parse(pullQuerySchema, request.query).from),
  );

  app.get('/v1/sync/stock', { config: { access: 'device' } }, async (request) =>
    pullStock(database, deviceOf(request), parse(stockQuerySchema, request.query).since ?? null),
  );

  app.get('/v1/orders', { config: { access: 'device' } }, async (request) =>
    lookUpBill(
      database,
      deviceOf(request).shopId,
      parseQuery(billLookupQuerySchema, request.query).documentNo,
    ),
  );

  registerQuarantine(app, database);
}

/** เจ้าของดูและจัดการงานที่ตรวจไม่ผ่าน */
function registerQuarantine(app: FastifyInstance, database: Database): void {
  const access = { config: { access: 'owner' } } as const;
  const contextOf = (request: FastifyRequest) => ({
    database,
    owner: ownerOf(request),
    onInternalError: reportInternalError(request),
  });

  app.get('/v1/sync/quarantine', access, async (request) =>
    listQuarantine(
      database,
      ownerOf(request).shopId,
      parseQuery(quarantineQuerySchema, request.query),
    ),
  );

  app.get('/v1/sync/quarantine/:id', access, async (request) =>
    readDetail(database, ownerOf(request).shopId, parse(idParamsSchema, request.params).id),
  );

  app.post('/v1/sync/quarantine/:id/resolve', access, async (request) =>
    resolveQuarantined(
      contextOf(request),
      parse(idParamsSchema, request.params).id,
      parse(resolveQuarantineSchema, request.body),
    ),
  );

  app.post('/v1/sync/quarantine/accept-revoked', access, async (request) =>
    acceptRevoked(contextOf(request), parse(acceptRevokedSchema, request.body)),
  );
}
