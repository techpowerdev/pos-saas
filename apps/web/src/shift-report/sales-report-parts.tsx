import { METHOD_NAMES, type SalesReport } from '@pos/core';
import { Card, formatBaht, formatQuantity, Notice } from '../platform/index.ts';
import { timeText } from '../sync/index.ts';
import styles from './sales-report.module.css';

/** บอกว่ายอดครบหรือยัง เครื่องที่ขาดเน็ตแจ้งจำนวนรอส่งไม่ได้ จึงบอกเวลาที่ติดต่อล่าสุดเสมอ */
export function Completeness({ report }: { report: SalesReport }) {
  const { registers, quarantined, readAt } = report;
  const lastSeen = (iso: string | null) =>
    iso ? `ติดต่อล่าสุด ${timeText(iso, readAt)}` : 'ยังไม่เคยติดต่อ';
  const waiting = registers.filter(({ pendingOps }) => pendingOps > 0);
  const others = registers.filter(({ pendingOps }) => pendingOps === 0);
  return (
    <>
      {(waiting.length > 0 || quarantined.billCount > 0) && (
        <Notice icon="cloud">
          <strong>ยอดอาจยังไม่ครบ</strong>
          {waiting.map(({ id, name, pendingOps, lastSeenAt }) => (
            <p key={id}>
              {name} มีรายการรอส่ง {pendingOps.toLocaleString('en')} รายการ {lastSeen(lastSeenAt)}
            </p>
          ))}
          {quarantined.billCount > 0 && (
            <p>
              มี {quarantined.billCount.toLocaleString('en')} บิลที่ต้องตรวจ ยอด{' '}
              {formatBaht(quarantined.totalSatang)} ยังไม่รวมในรายงาน
            </p>
          )}
        </Notice>
      )}
      {others.length > 0 && (
        <ul className={styles.registers}>
          {others.map(({ id, name, lastSeenAt }) => (
            <li key={id}>
              {name} {lastSeen(lastSeenAt)}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function Totals({ report }: { report: SalesReport }) {
  const { netSatang, totalSatang, refunds, billCount, averageSatang, uncosted } = report;
  const { serviceChargeSatang } = report;
  const { grossProfitSatang } = report;
  const hasSales = billCount > 0 || refunds.count > 0;
  return (
    <Card>
      <dl className={styles.totals}>
        <div data-main="">
          <dt>ยอดขายสุทธิ (บาท)</dt>
          <dd>{formatBaht(netSatang)}</dd>
        </div>
        {refunds.count > 0 && (
          <>
            <div>
              <dt>ขายก่อนหักคืน</dt>
              <dd>{formatBaht(totalSatang)}</dd>
            </div>
            <div>
              <dt>คืนเงิน {refunds.count.toLocaleString('en')} ใบ</dt>
              <dd>{formatBaht(-refunds.totalSatang)}</dd>
            </div>
          </>
        )}
        {serviceChargeSatang > 0 && (
          <div>
            <dt>{refunds.count > 0 ? 'ค่าบริการก่อนหักคืน' : 'ในนี้เป็นค่าบริการ'}</dt>
            <dd>{formatBaht(serviceChargeSatang)}</dd>
          </div>
        )}
        <div>
          <dt>จำนวนบิล</dt>
          <dd>{billCount.toLocaleString('en')}</dd>
        </div>
        {averageSatang !== null && (
          <div>
            <dt>เฉลี่ยต่อบิล</dt>
            <dd>{formatBaht(averageSatang)}</dd>
          </div>
        )}
        {hasSales && (
          <div>
            <dt>กำไรขั้นต้น</dt>
            <dd>{grossProfitSatang === null ? 'ยังบอกไม่ได้' : formatBaht(grossProfitSatang)}</dd>
          </div>
        )}
      </dl>
      {uncosted.productCount > 0 && (
        <p className={styles.detail}>
          กำไรไม่รวมยอดขาย {formatBaht(uncosted.totalSatang)} ของ{' '}
          {uncosted.productCount.toLocaleString('en')} สินค้าที่ยังไม่ใส่ต้นทุนตอนขาย
        </p>
      )}
      <p className={styles.detail}>
        {hasSales ? 'หักส่วนลดและคืนเงินแล้ว' : 'ยังไม่มีบิลในช่วงนี้'}
        {billCount > 0 && refunds.count > 0 && ' ยอดด้านล่างยังไม่หักคืนเงิน'}
      </p>
    </Card>
  );
}

type MethodAmounts = { rows: SalesReport['payments']; title: string; note: string };

/** ยอดแยกตามวิธีรับเงินหรือวิธีคืนเงิน */
export function MethodAmounts({ rows, title, note }: MethodAmounts) {
  if (rows.length === 0) return null;
  const most = Math.max(...rows.map(({ amountSatang }) => amountSatang));
  return (
    <Card>
      <div className={styles.section}>
        <h2>{title}</h2>
        <ul className={styles.list}>
          {rows.map(({ method, amountSatang }) => (
            <li key={method}>
              <div className={styles.row}>
                <span>{METHOD_NAMES[method]}</span>
                <strong>{formatBaht(amountSatang)}</strong>
              </div>
              <div className={styles.meter} style={{ width: `${(amountSatang / most) * 100}%` }} />
            </li>
          ))}
        </ul>
        <p className={styles.detail}>{note}</p>
      </div>
    </Card>
  );
}

type TopProductsProps = { products: SalesReport['topProducts']; hasServiceCharge: boolean };

export function TopProducts({ products, hasServiceCharge }: TopProductsProps) {
  return (
    <Card>
      <div className={styles.section}>
        <h2>ขายดี</h2>
        {hasServiceCharge && <p className={styles.detail}>ยอดของสินค้าไม่รวมค่าบริการ</p>}
        <ol className={`${styles.list} ${styles.ranks}`}>
          {products.map(({ productId, name, unitName, qtyMilli, totalSatang }, index) => (
            <li key={productId}>
              <div className={styles.row}>
                <span>
                  {index + 1}. {name}
                </span>
                <strong>{formatBaht(totalSatang)}</strong>
              </div>
              <span className={styles.detail}>
                {formatQuantity(qtyMilli)} {unitName}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </Card>
  );
}
