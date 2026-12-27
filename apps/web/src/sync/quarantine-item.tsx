import {
  cashMoveSchema,
  DISMISS_REASONS,
  type DismissReason,
  METHOD_NAMES,
  type OrderCreate,
  orderCreateSchema,
  type QuarantineDetail,
  type QuarantinedItem,
  type ResolveQuarantine,
  refundCreateSchema,
  serviceChargeLabel,
  shiftCloseSchema,
  shiftOpenSchema,
  waivedCodes,
} from '@pos/core';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import {
  Button,
  Card,
  ChoiceGroup,
  formatBaht,
  Icon,
  Notice,
  TextField,
} from '../platform/index.ts';
import { cashMoveTitle } from './cash-move-text.ts';
import styles from './quarantine.module.css';
import type { OwnerConnection, QuarantineClient } from './quarantine-client.ts';
import { dateText, itemTitle, reasonOf, timeText } from './quarantine-text.ts';
import { refundText } from './refund-text.ts';

export function BackHeading({ children, onBack }: { children: ReactNode; onBack: () => void }) {
  return (
    <header className={styles.heading}>
      <Button variant="plain" onClick={onBack}>
        <Icon name="back" />
        กลับ
      </Button>
      <h1>{children}</h1>
    </header>
  );
}

type QuarantineItemProps = {
  id: string;
  client: QuarantineClient;
  messageOf: OwnerConnection['messageOf'];
  /** `hasChanged` คือสาเหตุเปลี่ยนไป รายการที่โหลดไว้จึงเก่าแล้ว */
  onBack: (hasChanged: boolean) => void;
  /** จบเรื่องแล้ว กลับไปที่รายการพร้อมข้อความนี้ */
  onSettled: (message: string) => void;
};

const codeOf = (error: unknown) =>
  error instanceof Error && 'code' in error ? String(error.code) : null;

/** เนื้อหาของหนึ่งรายการ และสิ่งที่เจ้าของทำได้ */
export function QuarantineItem(props: QuarantineItemProps) {
  const { client, messageOf, onSettled } = props;
  // รหัสเปลี่ยนได้เมื่อเซิร์ฟเวอร์ย้ายรายการที่ลำดับซ้ำ
  const [id, setId] = useState(props.id);
  const [detail, setDetail] = useState<QuarantineDetail | null>(null);
  const [hasChanged, setHasChanged] = useState(false);
  const onBack = () => props.onBack(hasChanged);
  const [isDismissing, setDismissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setDetail(await client.detail(id));
    } catch (caught) {
      setError(messageOf(caught));
    }
  }, [client, id, messageOf]);
  useEffect(() => {
    load();
  }, [load]);

  if (!detail) {
    return (
      <div className={styles.page}>
        <BackHeading onBack={onBack}>บิลที่ต้องตรวจ</BackHeading>
        {error ? (
          <>
            <Notice tone="error">{error}</Notice>
            <Button
              onClick={() => {
                setError(null);
                load();
              }}
            >
              ลองใหม่
            </Button>
          </>
        ) : (
          <p role="status">กำลังโหลด</p>
        )}
      </div>
    );
  }

  const { item, payload, existingSoldAt } = detail;
  const title = itemTitle(item);
  const resolve = async (decision: ResolveQuarantine) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { status, item: left, released } = await client.resolve(id, decision);
      if (status === 'dismissed')
        return onSettled(
          `ปิดเรื่อง ${title} แล้ว ${item.type === 'refund.create' ? 'ไม่หักจากยอดขาย' : 'ไม่นับเป็นยอดขาย'}`,
        );
      if (status === 'applied') {
        const others = released > 0 ? ` และอีก ${released} รายการที่รอเรื่องนี้ผ่านตาม` : '';
        return onSettled(`บันทึก ${title} แล้ว${others}`);
      }
      setDismissing(false);
      setError('ยังไม่ผ่าน ดูสาเหตุล่าสุดด้านล่าง');
      setHasChanged(true);
      if (left) {
        setId(left.id);
        setDetail({ ...detail, item: left, existingSoldAt: null });
        // สาเหตุใหม่อาจมีรายละเอียดเพิ่ม ถ้าอ่านไม่ได้ก็ยังเห็นสาเหตุ
        const latest = await client.detail(left.id).catch(() => null);
        if (latest) setDetail(latest);
      }
    } catch (caught) {
      const code = codeOf(caught);
      const text = messageOf(caught);
      if (code === 'quarantine_resolved' || code === 'quarantine_not_found') return onSettled(text);
      if (code === 'quarantine_changed') {
        setHasChanged(true);
        await load();
      }
      setError(text);
    } finally {
      setBusy(false);
    }
  };

  if (isDismissing) {
    return (
      <Dismiss
        detail={detail}
        busy={busy}
        error={error}
        onBack={() => {
          setError(null);
          setDismissing(false);
        }}
        onDismiss={(reason, note) => resolve({ action: 'dismiss', reason, note })}
      />
    );
  }

  const reason = reasonOf(item);
  const canAccept = waivedCodes(item.errorCode).length > 0;
  const isBill = item.type === 'order.create';
  const order = isBill ? orderCreateSchema.safeParse(payload).data : undefined;
  const shift = item.type === 'shift.open' ? shiftOpenSchema.safeParse(payload).data : undefined;
  const closing =
    item.type === 'shift.close' ? shiftCloseSchema.safeParse(payload).data : undefined;
  const cash = item.type === 'cash.move' ? cashMoveSchema.safeParse(payload).data : undefined;
  const refund =
    item.type === 'refund.create' ? refundCreateSchema.safeParse(payload).data : undefined;
  const claimedAt =
    order?.soldAt ?? refund?.refundedAt ?? shift?.openedAt ?? closing?.closedAt ?? item.occurredAt;
  return (
    <div className={styles.page}>
      <BackHeading onBack={onBack}>{title}</BackHeading>
      {error && <Notice tone="error">{error}</Notice>}
      <Notice tone="error">
        <strong>{reason.title}</strong>
        <p>{reason.explain(item, { claimedAt, existingSoldAt })}</p>
      </Notice>
      {order ? (
        <Bill order={order} item={item} />
      ) : (
        <Card>
          <dl className={styles.lines}>
            {item.totalSatang !== null && (
              <Line
                label={refund ? 'ยอดคืน' : 'ยอดรวม'}
                value={formatBaht(item.totalSatang)}
                isStrong
              />
            )}
            {item.staffName && <Line label="พนักงาน" value={item.staffName} />}
            {claimedAt && (
              <Line
                label={shift ? 'เวลาเปิดกะ' : closing ? 'เวลาปิดกะ' : 'เวลาในเครื่อง'}
                value={timeText(claimedAt, item.receivedAt)}
              />
            )}
            {refund && (
              <>
                <Line label="วิธีและเหตุผล" value={refundText(refund)} />
                <Line label="หักยอดวันที่" value={dateText(refund.businessDate)} />
              </>
            )}
            {cash && (
              <Line label={cashMoveTitle(cash)} value={formatBaht(cash.amountSatang)} isStrong />
            )}
            {closing && (
              <>
                <Line label="นับได้" value={formatBaht(closing.countedSatang)} />
                <Line label="ควรมี" value={formatBaht(closing.expectedSatang)} />
              </>
            )}
            <Line label="เครื่อง" value={item.deviceLabel} />
            <Line label="จุดคิดเงิน" value={item.registerName} />
          </dl>
        </Card>
      )}
      <p className={styles.detail}>
        {canAccept
          ? isBill
            ? `ลูกค้าได้ใบเสร็จใบนี้ไปแล้ว ถ้าขายจริงให้รับบิล${order ? ` ยอดจะเข้าวันที่ ${dateText(order.businessDate)} และเปลี่ยนทีหลังไม่ได้` : ''}`
            : 'ถ้าเกิดขึ้นจริงให้รับรายการนี้ บิลที่รอรายการนี้จะถูกตรวจตามให้เอง'
          : 'ไม่ต้องขายซ้ำ ถ้าไม่รู้ว่าต้องแก้อะไร คัดลอกรหัสนี้ส่งให้ทีมช่วยเหลือ แก้แล้วกดตรวจอีกครั้ง'}
      </p>
      {!canAccept && <CopyCode code={`${item.errorCode} ${id}`} />}
      <Button
        variant="next"
        disabled={busy}
        onClick={() =>
          resolve(canAccept ? { action: 'accept', errorCode: item.errorCode } : { action: 'retry' })
        }
      >
        {busy ? 'กำลังทำ' : canAccept ? (isBill ? 'รับบิลนี้' : 'รับรายการนี้') : 'ตรวจอีกครั้ง'}
      </Button>
      <Button
        disabled={busy}
        onClick={() => {
          setError(null);
          setDismissing(true);
        }}
      >
        {isBill ? 'ปิดเรื่อง ไม่นับเป็นยอดขาย' : 'ปิดเรื่อง ไม่บันทึกรายการนี้'}
      </Button>
    </div>
  );
}

function Bill({ order, item }: { order: OrderCreate; item: QuarantinedItem }) {
  const timeOf = (iso: string) => timeText(iso, item.receivedAt);
  const soldAt = timeOf(order.soldAt);
  const issuedAt = timeOf(order.document.issuedAt);
  // ปกติเท่ากับเวลาขาย ถ้าต่างกันเจ้าของควรเห็น
  const paidTimes = new Set(order.payments.map(({ paidAt }) => timeOf(paidAt)));
  paidTimes.delete(soldAt);
  const discountSatang = order.lines.reduce(
    (total, line) => total + line.lineDiscountSatang,
    order.billDiscountSatang,
  );
  return (
    <Card>
      <dl className={styles.lines}>
        {order.lines.map((line, index) => (
          <Line
            // biome-ignore lint/suspicious/noArrayIndexKey: รายการในบิลที่ปิดแล้วไม่เปลี่ยน
            key={index}
            label={`${line.name} x ${line.qtyMilli / 1000}`}
            value={formatBaht(line.grossSatang)}
          />
        ))}
        {discountSatang > 0 && <Line label="ส่วนลด" value={`-${formatBaht(discountSatang)}`} />}
        {order.serviceChargeSatang > 0 && (
          <Line
            label={serviceChargeLabel(order.serviceChargeBp)}
            value={formatBaht(order.serviceChargeSatang)}
          />
        )}
        <Line label="รวม" value={formatBaht(order.totalSatang)} isStrong />
        {order.payments.map((payment, index) => (
          <Line
            // biome-ignore lint/suspicious/noArrayIndexKey: รายการในบิลที่ปิดแล้วไม่เปลี่ยน
            key={index}
            label={METHOD_NAMES[payment.method]}
            value={formatBaht(payment.amountSatang)}
          />
        ))}
        {item.staffName && <Line label="คนขาย" value={item.staffName} />}
        <Line label="เวลาขาย" value={soldAt} />
        {issuedAt !== soldAt && <Line label="เวลาออกใบเสร็จ" value={issuedAt} />}
        {[...paidTimes].map((time) => (
          <Line key={time} label="เวลารับเงิน" value={time} />
        ))}
        <Line label="ยอดเข้าวันที่" value={dateText(order.businessDate)} isStrong />
      </dl>
    </Card>
  );
}

type LineProps = { label: string; value: string; isStrong?: boolean };

const Line = ({ label, value, isStrong = false }: LineProps) => (
  <div data-strong={isStrong ? '' : undefined}>
    <dt>{label}</dt>
    <dd>{value}</dd>
  </div>
);

function CopyCode({ code }: { code: string }) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  return (
    <>
      <Button
        onClick={() =>
          navigator.clipboard.writeText(code).then(
            () => setResult('copied'),
            () => setResult('failed'),
          )
        }
      >
        คัดลอกรหัส {code.slice(-8)}
      </Button>
      <p role="status" className={styles.code}>
        {result === 'copied' && 'คัดลอกแล้ว'}
        {result === 'failed' && `คัดลอกเองไม่ได้ รหัสคือ ${code}`}
      </p>
    </>
  );
}

const DISMISS_LABELS: Record<DismissReason, string> = {
  sold_again: 'บันทึกบิลนี้ใหม่แล้ว',
  not_sold: 'ไม่ได้ขายจริง',
  other: 'เหตุผลอื่น',
};
const OTHER_DISMISS_LABELS: Record<DismissReason, string> = {
  sold_again: 'บันทึกรายการนี้ใหม่แล้ว',
  not_sold: 'ไม่ได้เกิดขึ้นจริง',
  other: 'เหตุผลอื่น',
};

type DismissProps = {
  detail: QuarantineDetail;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onDismiss: (reason: DismissReason, note: string) => void;
};

function Dismiss({ detail: { item }, busy, error, onBack, onDismiss }: DismissProps) {
  const [reason, setReason] = useState<DismissReason | null>(null);
  const [note, setNote] = useState('');
  const isBill = item.type === 'order.create';
  const labels = isBill ? DISMISS_LABELS : OTHER_DISMISS_LABELS;
  return (
    <div className={styles.page}>
      <BackHeading onBack={onBack}>{isBill ? 'ปิดเรื่องโดยไม่นับ' : 'ปิดเรื่องโดยไม่บันทึก'}</BackHeading>
      <p>
        {itemTitle(item)}
        {item.totalSatang !== null && ` ยอด ${formatBaht(item.totalSatang)} บาท`}{' '}
        {isBill ? 'จะไม่อยู่ในยอดขาย' : 'จะไม่ถูกบันทึก'} ข้อมูลยังเก็บไว้ และมีประวัติว่าใครปิด แต่เปิดเรื่องนี้ใหม่ไม่ได้
      </p>
      {item.type === 'shift.open' && (
        <Notice tone="error">บิลที่ขายในกะนี้จะรับเข้าระบบไม่ได้ ถ้าเปิดกะจริง ให้กลับไปรับรายการนี้แทน</Notice>
      )}
      <ChoiceGroup
        label="เหตุผล"
        options={DISMISS_REASONS.map((value) => ({ value, label: labels[value] }))}
        value={reason}
        onChange={setReason}
      />
      {reason === 'other' && (
        <TextField
          label="บอกเหตุผล"
          value={note}
          maxLength={200}
          onChange={(event) => setNote(event.target.value)}
        />
      )}
      {error && <Notice tone="error">{error}</Notice>}
      <Button
        variant="next"
        disabled={busy || !reason || (reason === 'other' && note.trim() === '')}
        onClick={() => reason && onDismiss(reason, reason === 'other' ? note : '')}
      >
        {busy ? 'กำลังทำ' : 'ปิดเรื่อง'}
      </Button>
      <Button disabled={busy} onClick={onBack}>
        {isBill ? 'กลับไปดูบิล' : 'กลับไปดูรายการ'}
      </Button>
    </div>
  );
}
