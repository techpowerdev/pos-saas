import type { SalesReport } from '@pos/core';
import { DayTable, SalesChart } from './sales-chart.tsx';
import styles from './sales-report.module.css';
import { Completeness, MethodAmounts, TopProducts, Totals } from './sales-report-parts.tsx';

export function SalesReportBody({ report }: { report: SalesReport }) {
  return (
    <>
      <Completeness report={report} />
      <div className={styles.cards}>
        <Totals report={report} />
        {report.billCount > 0 && (
          <>
            <SalesChart report={report} />
            <MethodAmounts
              title="วิธีรับเงิน"
              rows={report.payments}
              note="พร้อมเพย์ โอน และบัตร คนขายเป็นผู้ยืนยันว่าเงินเข้า"
            />
          </>
        )}
        <MethodAmounts
          title="คืนเงินทางไหน"
          rows={report.refunds.methods}
          note="บิลเดิมอาจขายก่อนช่วงนี้"
        />
        {report.billCount > 0 && (
          <TopProducts
            products={report.topProducts}
            hasServiceCharge={report.serviceChargeSatang > 0}
          />
        )}
      </div>
      {(report.billCount > 0 || report.refunds.count > 0) && report.days.length > 1 && (
        <DayTable days={report.days} />
      )}
    </>
  );
}
