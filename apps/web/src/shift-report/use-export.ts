import { type ReportRange, salesExportSchema } from '@pos/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { mustShare, saveFile } from '../platform/index.ts';
import type { OwnerConnection } from '../sync/index.ts';

/** ช่วงยาวบนเน็ตมือถือใช้เวลานานกว่าหน้ารายงาน */
const EXPORT_TIMEOUT_MS = 60_000;

export type ExportState =
  | { name: 'idle' }
  | { name: 'working' }
  /** รอให้แตะบันทึก เพราะเครื่องนี้เปิดเมนูแชร์เองไม่ได้ */
  | { name: 'ready'; file: File }
  | { name: 'saved'; fileName: string }
  | { name: 'failed'; isOffline: boolean; message: string };

const IDLE: ExportState = { name: 'idle' };
const failed = (message: string): ExportState => ({ name: 'failed', isOffline: false, message });

/** ทำไฟล์ Excel ในเครื่องนี้ `scope` เปลี่ยนเมื่อไรไฟล์เดิมถูกยกเลิก */
export function useExport(connection: OwnerConnection, scope: unknown) {
  const [state, setState] = useState(IDLE);
  const latest = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: ยกเลิกทุกครั้งที่เปลี่ยนช่วง
  useEffect(() => {
    setState(IDLE);
    return () => {
      latest.current += 1;
    };
  }, [scope]);

  const start = useCallback(
    async ({ from, to }: ReportRange) => {
      const mine = ++latest.current;
      const isCancelled = () => mine !== latest.current;
      setState({ name: 'working' });
      const finish = (next: ExportState) => {
        if (!isCancelled()) setState(next);
      };
      try {
        // โหลดก่อนขอข้อมูล เน็ตที่หลุดจึงรู้ตั้งแต่ต้น
        const maker = await import('./export-file.ts').catch(() => null);
        if (!maker) return finish(failed('เปิดตัวทำไฟล์ไม่สำเร็จ ตรวจเน็ตแล้วลองใหม่'));
        const url = `/v1/reports/export?${new URLSearchParams({ from, to })}`;
        const data = await connection.request(
          salesExportSchema,
          'GET',
          url,
          undefined,
          EXPORT_TIMEOUT_MS,
        );
        if (isCancelled()) return;
        const file = await maker.createExportFile(data, isCancelled);
        if (!file || isCancelled()) return;
        if (mustShare(file)) return finish({ name: 'ready', file });
        await saveFile(file);
        finish({ name: 'saved', fileName: file.name });
      } catch (error) {
        const isOffline = error instanceof Error && 'code' in error && error.code === 'offline';
        finish({ name: 'failed', isOffline, message: connection.messageOf(error) });
      }
    },
    [connection],
  );

  /** ปิดเมนูแชร์โดยไม่บันทึกแล้วกดใหม่ได้ */
  const share = useCallback((file: File) => {
    const mine = latest.current;
    saveFile(file).catch(() => {
      if (mine === latest.current) setState(failed('เปิดเมนูบันทึกไม่สำเร็จ ลองส่งออกใหม่'));
    });
  }, []);

  /** ยอดบนจออ่านใหม่แล้ว ไฟล์ที่ทำจากยอดเก่าจึงใช้ต่อไม่ได้ */
  const discard = useCallback(() => {
    latest.current += 1;
    setState(IDLE);
  }, []);
  return { state, start, share, discard };
}
