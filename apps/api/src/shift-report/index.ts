import {
  type SalesExport,
  type SalesReport,
  type ShiftDetail,
  type ShiftList,
  salesReportQuerySchema,
} from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ownerOf, parse, parseQuery } from '../account/index.ts';
import { type Database, gzipReply } from '../platform/index.ts';
import { readSalesExport } from './sales-export.ts';
import { readSalesReport } from './sales-report.ts';
import { readShiftDetail, readShiftList } from './shift-report.ts';

const idParams = z.object({ id: z.guid() });

export function registerReports(app: FastifyInstance, database: Database): void {
  app.get(
    '/v1/reports/sales',
    { config: { access: 'owner' } },
    async (request): Promise<SalesReport> =>
      readSalesReport(
        database,
        ownerOf(request).shopId,
        parseQuery(salesReportQuerySchema, request.query),
      ),
  );
  app.get(
    '/v1/reports/export',
    { config: { access: 'owner' }, onSend: gzipReply },
    async (request): Promise<SalesExport> =>
      readSalesExport(
        database,
        ownerOf(request).shopId,
        parseQuery(salesReportQuerySchema, request.query),
      ),
  );
  app.get(
    '/v1/reports/shifts',
    { config: { access: 'owner' } },
    async (request): Promise<ShiftList> =>
      readShiftList(
        database,
        ownerOf(request).shopId,
        parseQuery(salesReportQuerySchema, request.query),
      ),
  );
  app.get(
    '/v1/reports/shifts/:id',
    { config: { access: 'owner' } },
    async (request): Promise<ShiftDetail> =>
      readShiftDetail(database, ownerOf(request).shopId, parse(idParams, request.params).id),
  );
}
