import { type SalesReport, salesReportQuerySchema } from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { ownerOf, parseQuery } from '../account/index.ts';
import type { Database } from '../platform/index.ts';
import { readSalesReport } from './sales-report.ts';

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
}
