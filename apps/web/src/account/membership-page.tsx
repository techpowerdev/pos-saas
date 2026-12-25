import { createMembershipNoticeSchema, type Membership, promptpayPayload } from '@pos/core';
import { useEffect, useState } from 'react';
import {
  Button,
  Card,
  Dialog,
  dateText,
  formatBaht,
  Notice,
  QrCode,
  saveQrImage,
  TextField,
} from '../platform/index.ts';
import accountStyles from './account.module.css';
import { ApiError, api } from './api.ts';
import { KnownMembership } from './known-membership.tsx';
import styles from './membership.module.css';
import { Facts, PageHeading, PaymentRow, type Plan, PlanChoice } from './membership-parts.tsx';
import {
  entitlementText,
  fromTimeInput,
  momentText,
  PLAN_NAMES,
  toTimeInput,
} from './membership-text.ts';
import { useOwnerTask } from './owner-task.tsx';
import { Form, fieldErrors, useTask } from './screen.tsx';

type Offer = NonNullable<Membership['offer']>;
/** ราคาและบัญชีที่เห็นตอนเลือกจ่าย ไม่เปลี่ยนตามข้อมูลที่โหลดใหม่ เพราะร้านอาจโอนไปแล้ว */
type Purchase = Pick<Offer, 'promptpayId' | 'payeeName'> & Offer['plans'][number];
type Step = { name: 'home' } | { name: 'pay' | 'notify'; purchase: Purchase };

/** ค่าสมาชิกของร้าน เจ้าของดูวันหมดอายุ จ่าย และแจ้งโอน */
export function MembershipPage({ onEnded }: { onEnded: () => void }) {
  const [membership, setMembership] = useState<Membership | null>(null);
  const [step, setStep] = useState<Step>({ name: 'home' });
  const { busy, error, run, confirm } = useOwnerTask(onEnded);

  const load = () => run(async () => setMembership(await api.membership()));
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    load();
  }, []);

  /** โหลดใหม่เสมอ เพราะอาจแจ้งโอนไปแล้วแต่ไม่ได้คำตอบ ร้านต้องไม่ถูกชวนให้โอนซ้ำ */
  const goHome = () => {
    setMembership(null);
    setStep({ name: 'home' });
    load();
  };

  if (step.name === 'pay') {
    return (
      <PayStep
        purchase={step.purchase}
        onBack={goHome}
        onPaid={() => setStep({ name: 'notify', purchase: step.purchase })}
      />
    );
  }
  if (step.name === 'notify') {
    return (
      <>
        <NotifyStep
          purchase={step.purchase}
          busy={busy}
          error={error}
          onBack={error ? goHome : () => setStep({ name: 'pay', purchase: step.purchase })}
          onSubmit={(notice) =>
            run(async () => {
              try {
                setMembership(await api.notifyTransfer(notice));
              } catch (caught) {
                if (!(caught instanceof ApiError && caught.code === 'notice_pending')) throw caught;
                // แจ้งไว้แล้วจากครั้งก่อนหรือเครื่องอื่น ให้เห็นรายการนั้น
                setMembership(await api.membership());
              }
              setStep({ name: 'home' });
            })
          }
        />
        {confirm}
      </>
    );
  }

  const cancel = (id: string) =>
    run(async () => {
      try {
        setMembership(await api.cancelNotice(id));
      } catch (caught) {
        // ทีมงานตรวจเสร็จก่อน ให้เห็นผลล่าสุดพร้อมเหตุผลที่ยกเลิกไม่ได้
        if (caught instanceof ApiError && caught.code === 'notice_closed') {
          setMembership(await api.membership());
        }
        throw caught;
      }
    });

  return (
    <>
      <h1>ค่าสมาชิก</h1>
      {error && <Notice tone="error">{error}</Notice>}
      {!membership && error && (
        <>
          <KnownMembership />
          <Button onClick={load}>ลองใหม่</Button>
        </>
      )}
      {membership && (
        <MembershipHome
          membership={membership}
          busy={busy}
          onRefresh={load}
          onCancel={cancel}
          onPay={(purchase) => setStep({ name: 'pay', purchase })}
        />
      )}
      {confirm}
    </>
  );
}

type MembershipHomeProps = {
  membership: Membership;
  busy: boolean;
  onRefresh: () => void;
  onCancel: (noticeId: string) => void;
  onPay: (purchase: Purchase) => void;
};

function MembershipHome(props: MembershipHomeProps) {
  const { membership, busy, onRefresh, onCancel, onPay } = props;
  const { entitlement, offer, notice, payments } = membership;
  const [plan, setPlan] = useState<Plan>('month');
  const [isCancelling, setIsCancelling] = useState(false);
  const status = entitlementText(entitlement);
  const chosen = offer?.plans.find((item) => item.plan === plan);
  const isPending = notice?.status === 'pending';

  return (
    <>
      <Notice tone={status.isEnded ? 'error' : 'info'} icon={status.isEnded ? 'warning' : 'ok'}>
        <strong>{status.title}</strong>
        <br />
        {status.detail}
        {entitlement?.status === 'active' && ' ต่ออายุตอนนี้ วันที่เหลือไม่หาย'}
      </Notice>

      {notice?.status === 'rejected' && (
        <Notice tone="error">
          <strong>ทีมงานยังไม่พบเงินที่แจ้งโอน {formatBaht(notice.amountSatang)} บาท</strong>
          <br />
          {notice.rejectReason}
        </Notice>
      )}

      {isPending && (
        <>
          <Notice icon="cloud">
            <strong>รอทีมงานตรวจเงินเข้า</strong>
            <br />
            แจ้งเมื่อ {momentText(notice.createdAt)} ไม่ต้องโอนซ้ำ วันหมดอายุจะเปลี่ยนหลังตรวจแล้ว
          </Notice>
          <Card>
            <Facts
              rows={[
                ['ยอดที่แจ้ง', `${formatBaht(notice.amountSatang)} บาท`],
                ['ต่ออายุ', PLAN_NAMES[notice.plan]],
                ['โอนจาก', notice.payerName],
                ['โอนเมื่อ', momentText(notice.transferredAt)],
              ]}
            />
          </Card>
          <div className={styles.actions}>
            <Button disabled={busy} onClick={onRefresh}>
              ดูผลล่าสุด
            </Button>
            <Button disabled={busy} onClick={() => setIsCancelling(true)}>
              ยกเลิกการแจ้งนี้
            </Button>
          </div>
        </>
      )}

      {!isPending && !offer && <Notice>ยังไม่เปิดรับจ่ายในแอป กรุณาติดต่อทีมงานเพื่อต่ออายุ</Notice>}
      {!isPending && offer && chosen && (
        <>
          <PlanChoice value={plan} onChange={setPlan} prices={offer.plans} />
          <Button
            variant="next"
            disabled={busy}
            onClick={() =>
              onPay({ promptpayId: offer.promptpayId, payeeName: offer.payeeName, ...chosen })
            }
          >
            จ่ายด้วยพร้อมเพย์
          </Button>
        </>
      )}

      {payments.length > 0 && (
        <Card>
          <h2>การจ่ายที่ผ่านมา</h2>
          <ul className={styles.rows}>
            {payments.map((payment) => (
              <PaymentRow key={payment.id} payment={payment} />
            ))}
          </ul>
        </Card>
      )}

      {isPending && isCancelling && (
        <Dialog title="ยกเลิกการแจ้งโอน" onClose={() => setIsCancelling(false)}>
          <p>ทีมงานจะไม่ตรวจรายการนี้ ถ้าโอนเงินไปแล้วอย่ายกเลิก</p>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => {
              setIsCancelling(false);
              onCancel(notice.id);
            }}
          >
            ยกเลิกการแจ้ง
          </Button>
        </Dialog>
      )}
    </>
  );
}

type PayStepProps = { purchase: Purchase; onBack: () => void; onPaid: () => void };

function PayStep({ purchase, onBack, onPaid }: PayStepProps) {
  const { plan, amountSatang, paidUntil, promptpayId, payeeName } = purchase;
  const { busy, error, run } = useTask();
  const text = promptpayPayload(promptpayId, amountSatang);
  const amount = formatBaht(amountSatang);
  return (
    <>
      <PageHeading onBack={onBack}>จ่ายค่าสมาชิก</PageHeading>
      <Card>
        <div className={styles.qr}>
          <QrCode text={text} label={`QR พร้อมเพย์ ${amount} บาท`} />
          <strong>{amount} บาท</strong>
          <span>บัญชี: {payeeName}</span>
          <span>
            {PLAN_NAMES[plan]} ถึง {dateText(paidUntil)}
          </span>
        </div>
      </Card>
      <p className={accountStyles.detail}>
        จ่ายด้วยมือถือเครื่องนี้ ให้บันทึกรูป แล้วเปิดในแอปธนาคาร ตรวจชื่อบัญชีและยอดก่อนโอน
      </p>
      {error && <Notice tone="error">{error}</Notice>}
      <Button
        disabled={busy}
        onClick={() => run(() => saveQrImage(text, `membership-${plan}.png`))}
      >
        บันทึกรูป QR
      </Button>
      <Button variant="next" onClick={onPaid}>
        โอนแล้ว แจ้งทีมงาน
      </Button>
    </>
  );
}

type NotifyStepProps = {
  purchase: Purchase;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onSubmit: (notice: Parameters<typeof api.notifyTransfer>[0]) => void;
};

function NotifyStep({ purchase, busy, error, onBack, onSubmit }: NotifyStepProps) {
  const { plan, amountSatang } = purchase;
  // รหัสเดียวตลอดหน้านี้ กดซ้ำหลังเน็ตหลุดจึงได้รายการเดียว
  const [id] = useState(() => crypto.randomUUID());
  const [payerName, setPayerName] = useState('');
  const [time, setTime] = useState(() => toTimeInput(Date.now()));
  const [errors, setErrors] = useState<Record<string, string>>({});

  const submit = () => {
    const transferredAt = fromTimeInput(time);
    const result = createMembershipNoticeSchema.safeParse({
      id,
      plan,
      amountSatang,
      payerName,
      transferredAt,
    });
    setErrors(fieldErrors(result));
    if (result.success) onSubmit(result.data);
  };

  return (
    <>
      <PageHeading onBack={onBack}>แจ้งการโอน</PageHeading>
      <Card>
        <Facts
          rows={[
            ['ยอดที่โอน', `${formatBaht(amountSatang)} บาท`],
            ['ต่ออายุ', PLAN_NAMES[plan]],
          ]}
        />
      </Card>
      <Form submit="ส่งให้ทีมงานตรวจ" busy={busy} error={error} onSubmit={submit}>
        <TextField
          label="ชื่อบัญชีที่ใช้โอน"
          hint="ทีมงานใช้ชื่อนี้หาเงินที่เข้ามา"
          autoComplete="off"
          maxLength={120}
          value={payerName}
          error={errors.payerName}
          onChange={(event) => setPayerName(event.target.value)}
        />
        <TextField
          label="โอนเมื่อ"
          type="datetime-local"
          value={time}
          error={errors.transferredAt && 'กรุณาใส่วันและเวลาที่โอน'}
          onChange={(event) => setTime(event.target.value)}
        />
        <Notice>วันหมดอายุจะเปลี่ยนหลังทีมงานตรวจเงินเข้าแล้ว</Notice>
      </Form>
    </>
  );
}
