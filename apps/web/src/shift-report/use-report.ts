import type { SalesReportQuery } from '@pos/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { OwnerConnection } from '../sync/index.ts';

export type ReportSource<Report> = {
  schema: { parse(value: unknown): Report };
  /** `null` คือยังไม่ต้องโหลด */
  path: string | null;
  query?: SalesReportQuery | null;
};

export type LoadedReport<Report> = {
  report: Report | null;
  error: { isOffline: boolean; message: string } | null;
  reload: () => void;
};

/** เอายอดเดิมออกก่อนโหลดเสมอ ยอดเก่าจึงไม่ถูกอ่านเป็นยอดของช่วงใหม่ */
export function useReport<Report>(
  connection: OwnerConnection,
  { schema, path, query = null }: ReportSource<Report>,
): LoadedReport<Report> {
  type Loaded = Pick<LoadedReport<Report>, 'report' | 'error'> & {
    /** คำขอที่ได้ผลนี้มา */
    path: string | null;
    query: SalesReportQuery | null;
  };
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const latest = useRef(0);
  const load = useCallback(async () => {
    const mine = ++latest.current;
    setLoaded(null);
    if (!path) return;
    let next: Loaded;
    try {
      const url = query ? `${path}?${new URLSearchParams(query)}` : path;
      next = { report: await connection.request(schema, 'GET', url), error: null, path, query };
    } catch (error) {
      const isOffline = error instanceof Error && 'code' in error && error.code === 'offline';
      const message = connection.messageOf(error);
      next = { report: null, error: { isOffline, message }, path, query };
    }
    // เลือกช่วงใหม่หรือออกจากหน้านี้ระหว่างรอแล้ว
    if (mine === latest.current) setLoaded(next);
  }, [connection, schema, path, query]);
  useEffect(() => {
    load();
    return () => {
      latest.current += 1;
    };
  }, [load]);
  // ไม่รอให้ effect ล้างค่า เพราะจอจะวาดยอดเดิมคู่กับช่วงใหม่ก่อนหนึ่งครั้ง
  const isCurrent = loaded?.path === path && loaded.query === query;
  return {
    report: isCurrent ? loaded.report : null,
    error: isCurrent ? loaded.error : null,
    reload: load,
  };
}
