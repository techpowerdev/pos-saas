import { SalesReportPage } from '../shift-report/index.ts';
import { useOwnerConnection } from './owner-connection.ts';

export function ReportTab({ onEnded }: { onEnded: () => void }) {
  return <SalesReportPage connection={useOwnerConnection(onEnded)} />;
}
