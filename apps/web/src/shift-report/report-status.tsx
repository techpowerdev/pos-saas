import { Button, Notice } from '../platform/index.ts';
import styles from './sales-report.module.css';
import type { LoadedReport } from './use-report.ts';

type ReportStatusProps = { loaded: LoadedReport<unknown>; isWaiting: boolean };

/** กำลังโหลด หรือโหลดไม่สำเร็จ ใช้กับทุกรายงาน */
export function ReportStatus({ loaded: { report, error, reload }, isWaiting }: ReportStatusProps) {
  return (
    <>
      <p role="status" className={styles.status}>
        {isWaiting && !report && !error && 'กำลังโหลด'}
      </p>
      {error && (
        <>
          {error.isOffline ? (
            <Notice icon="cloud">
              <strong>ดูรายงานได้เมื่อมีเน็ต</strong>
              <p>บิลที่ขายไว้ยังอยู่ในเครื่องครบ ตรวจอินเทอร์เน็ตแล้วลองใหม่</p>
            </Notice>
          ) : (
            <Notice tone="error">{error.message}</Notice>
          )}
          <Button onClick={reload}>ลองใหม่</Button>
        </>
      )}
    </>
  );
}
