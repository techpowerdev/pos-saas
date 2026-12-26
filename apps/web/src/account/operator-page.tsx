import {
  type OperatorMemberships,
  type OperatorShopDetail,
  parsePrice,
  recordMembershipPaymentSchema,
  rejectMembershipNoticeSchema,
} from '@pos/core';
import { type MouseEvent, useEffect, useState } from 'react';
import {
  Button,
  Card,
  ChoiceGroup,
  Dialog,
  dateText,
  formatBaht,
  ignoreRepeatTap,
  Notice,
  Snackbar,
  TextField,
} from '../platform/index.ts';
import { ApiError, api } from './api.ts';
import styles from './membership.module.css';
import { Facts, PageHeading, PaymentRow, type Plan, PlanChoice } from './membership-parts.tsx';
import {
  entitlementText,
  fromTimeInput,
  momentText,
  PLAN_NAMES,
  toTimeInput,
} from './membership-text.ts';
import { OperatorLegalPage } from './operator-legal-page.tsx';
import { OperatorRecoveryPage } from './operator-recovery-page.tsx';
import { useOwnerTask } from './owner-task.tsx';
import { Form, fieldErrors } from './screen.tsx';

const PROMPT = { title: 'ยืนยันว่าเป็นทีมงาน', text: 'ใส่เบอร์ของทีมงานเพื่อรับรหัส SMS ใหม่' };
const MAX_LISTED = 100;

/** ทีมงานตรวจเงินเข้าและต่ออายุให้ร้าน */
export function OperatorPage({ onEnded }: { onEnded: () => void }) {
  const [shopId, setShopId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [isLegalOpen, setIsLegalOpen] = useState(false);
  const [isRecoveryOpen, setIsRecoveryOpen] = useState(false);
  if (isRecoveryOpen) {
    return (
      <OperatorRecoveryPage
        prompt={PROMPT}
        onBack={() => setIsRecoveryOpen(false)}
        onEnded={onEnded}
      />
    );
  }
  if (isLegalOpen) {
    return (
      <OperatorLegalPage prompt={PROMPT} onBack={() => setIsLegalOpen(false)} onEnded={onEnded} />
    );
  }
  return shopId ? (
    <ShopPage key={shopId} shopId={shopId} onBack={() => setShopId(null)} onEnded={onEnded} />
  ) : (
    <ShopList
      search={search}
      onSearch={setSearch}
      onOpen={setShopId}
      onOpenLegal={() => setIsLegalOpen(true)}
      onOpenRecoveries={() => setIsRecoveryOpen(true)}
      onEnded={onEnded}
    />
  );
}

type ShopListProps = {
  /** คำค้นล่าสุด กลับจากหน้าร้านแล้วยังอยู่ที่ผลเดิม */
  search: string;
  onSearch: (text: string) => void;
  onOpen: (shopId: string) => void;
  onOpenLegal: () => void;
  onOpenRecoveries: () => void;
  onEnded: () => void;
};

function ShopList(props: ShopListProps) {
  const { search, onSearch, onOpen, onOpenLegal, onOpenRecoveries, onEnded } = props;
  const [recoveryCount, setRecoveryCount] = useState(0);
  const [list, setList] = useState<(OperatorMemberships & { search: string }) | null>(null);
  const [text, setText] = useState(search);
  const { busy, error, run, confirm } = useOwnerTask(onEnded, PROMPT);
  const open = ({ nativeEvent }: MouseEvent, shopId: string) => {
    // แตะซ้ำเร็ว ๆ ต้องไม่ไปโดนปุ่มยืนยันเงินในหน้าร้าน
    ignoreRepeatTap(nativeEvent);
    onOpen(shopId);
  };
  const load = (name: string) =>
    run(async () => {
      setList({ ...(await api.operatorMemberships(name)), search: name });
      onSearch(name);
    });
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    load(search);
    // นับไม่ได้ก็ยังเปิดหน้าคำขอได้
    api
      .operatorRecoveries()
      .then(({ length }) => setRecoveryCount(length))
      .catch(() => {});
  }, []);

  return (
    <>
      <h1>{list ? `รอตรวจ ${list.notices.length} รายการ` : 'รอตรวจ'}</h1>
      {error && <Notice tone="error">{error}</Notice>}
      {list && list.notices.length > 0 && (
        <Card>
          <ul className={styles.rows}>
            {list.notices.map((notice) => (
              <li key={`${notice.shop.id} ${notice.id}`}>
                <Button variant="plain" onClick={(event) => open(event, notice.shop.id)}>
                  <span className={styles.row}>
                    <strong>{notice.shop.name}</strong>
                    <span>โอนจาก {notice.payerName}</span>
                    <span>
                      {momentText(notice.transferredAt)} {PLAN_NAMES[notice.plan]}
                    </span>
                  </span>
                  <span className={styles.amount}>{formatBaht(notice.amountSatang)}</span>
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Button disabled={busy} onClick={() => load(search)}>
        โหลดรายการใหม่
      </Button>

      <Button
        onClick={({ nativeEvent }) => {
          ignoreRepeatTap(nativeEvent);
          onOpenRecoveries();
        }}
      >
        {recoveryCount > 0 ? `คำขอกู้ร้าน (${recoveryCount})` : 'คำขอกู้ร้าน'}
      </Button>

      <h2>{list?.search ? `ผลการค้นหา “${list.search}”` : 'ใกล้หมดหรือหมดแล้ว'}</h2>
      <form
        className={styles.stack}
        onSubmit={(event) => {
          event.preventDefault();
          load(text.trim());
        }}
      >
        <TextField
          label="ค้นชื่อร้าน"
          icon="search"
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          maxLength={120}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <Button type="submit" disabled={busy}>
          ค้นหาร้าน
        </Button>
      </form>
      {list?.shops.length === 0 && <p>ไม่มีร้านในรายการนี้</p>}
      {list && list.shops.length > 0 && (
        <Card>
          <ul className={styles.rows}>
            {list.shops.map((shop) => {
              const { title, detail, isEnded } = entitlementText(shop.entitlement);
              return (
                <li key={shop.id}>
                  <Button variant="plain" onClick={(event) => open(event, shop.id)}>
                    <span className={styles.row}>
                      <strong>{shop.name}</strong>
                      <span>{title}</span>
                      <span data-ended={isEnded ? '' : undefined}>{detail}</span>
                    </span>
                  </Button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      {list?.shops.length === MAX_LISTED && <p>แสดง {MAX_LISTED} ร้านแรก ค้นชื่อร้านเพื่อหาร้านอื่น</p>}
      <Button
        onClick={({ nativeEvent }) => {
          ignoreRepeatTap(nativeEvent);
          onOpenLegal();
        }}
      >
        ข้อตกลงและนโยบาย
      </Button>
      {confirm}
    </>
  );
}

/** ข้อมูลที่เห็นอยู่เก่าแล้ว ต้องโหลดใหม่ก่อนทำต่อ */
const OUTDATED_CODES = ['notice_closed', 'payment_exists', 'payment_voided', 'not_latest'];

type ShopNotice = OperatorShopDetail['notices'][number];
type Open =
  | { type: 'record' }
  | { type: 'reject'; notice: ShopNotice }
  | { type: 'void'; payment: OperatorShopDetail['payments'][number] };

type ShopPageProps = { shopId: string; onBack: () => void; onEnded: () => void };

function ShopPage({ shopId, onBack, onEnded }: ShopPageProps) {
  const [shop, setShop] = useState<OperatorShopDetail | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const { busy, error, run, clearError, confirm } = useOwnerTask(onEnded, PROMPT);
  const load = () => run(async () => setShop(await api.operatorShop(shopId)));
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    load();
  }, []);

  const act = (task: () => Promise<OperatorShopDetail>, done: string) =>
    run(async () => {
      setMessage(null);
      try {
        const latest = await task();
        setShop(latest);
        setOpen(null);
        setMessage(`${done} ${entitlementText(latest.entitlement).title}`);
      } catch (caught) {
        if (caught instanceof ApiError && caught.code === 'offline') {
          // อาจบันทึกไปแล้วแต่ไม่ได้คำตอบ ต้องเห็นข้อมูลล่าสุดก่อนทำต่อ ไม่งั้นร้านได้วันสองครั้ง
          setOpen(null);
          setShop(null);
        }
        if (caught instanceof ApiError && OUTDATED_CODES.includes(caught.code)) {
          setOpen(null);
          setShop(await api.operatorShop(shopId));
        }
        throw caught;
      }
    });
  const show = (next: Open) => {
    setMessage(null);
    clearError();
    setOpen(next);
  };
  const close = () => setOpen(null);
  const status = shop && entitlementText(shop.entitlement);
  const voidable = shop?.payments.find((payment) => !payment.voidedAt);

  return (
    <>
      <PageHeading onBack={onBack}>{shop?.name ?? 'ร้าน'}</PageHeading>
      {error && !open && <Notice tone="error">{error}</Notice>}
      <Snackbar message={message} />
      {!shop && error && <Button onClick={load}>ลองใหม่</Button>}
      {shop && status && (
        <>
          <Notice tone={status.isEnded ? 'error' : 'info'} icon={status.isEnded ? 'warning' : 'ok'}>
            <strong>{status.title}</strong>
            <br />
            {status.detail}
          </Notice>
          {shop.notices.map((notice) => (
            <NoticeToCheck
              key={notice.id}
              notice={notice}
              payments={shop.payments}
              busy={busy}
              onConfirm={() => act(() => api.confirmNotice(shopId, notice.id), 'ต่ออายุแล้ว')}
              onReject={() => show({ type: 'reject', notice })}
            />
          ))}
          <Button disabled={busy} onClick={() => show({ type: 'record' })}>
            บันทึกการจ่ายหรือเพิ่มวันเอง
          </Button>
          {shop.payments.length > 0 && (
            <Card>
              <h2>การจ่ายทั้งหมด</h2>
              <ul className={styles.rows}>
                {shop.payments.map((payment) => (
                  <PaymentRow
                    key={payment.id}
                    payment={payment}
                    action={
                      payment === voidable && (
                        <Button
                          variant="danger"
                          size="small"
                          disabled={busy}
                          onClick={() => show({ type: 'void', payment })}
                        >
                          ยกเลิกรายการนี้
                        </Button>
                      )
                    }
                  >
                    <span>
                      บันทึกโดย {payment.recordedBy} เมื่อ {momentText(payment.recordedAt)}
                    </span>
                    {payment.note && <span>หมายเหตุ: {payment.note}</span>}
                    {payment.voidedBy && <span>ยกเลิกโดย {payment.voidedBy}</span>}
                  </PaymentRow>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}

      {open?.type === 'record' && (
        <Dialog title="บันทึกการจ่ายเอง" onClose={close}>
          {shop && shop.notices.length > 0 && (
            <Notice>
              ร้านนี้มีรายการแจ้งโอนที่รอตรวจ ถ้าเป็นเงินก้อนเดียวกัน ให้ยืนยันรายการนั้นแทน ไม่อย่างนั้นร้านจะได้วันสองครั้ง
            </Notice>
          )}
          <RecordForm
            busy={busy}
            error={error}
            onSubmit={(payment) => act(() => api.recordPayment(shopId, payment), 'บันทึกแล้ว')}
          />
        </Dialog>
      )}
      {open?.type === 'reject' && (
        <Dialog title="ไม่พบเงิน แจ้งกลับร้าน" onClose={close}>
          <ReasonForm
            submit="แจ้งกลับร้าน"
            busy={busy}
            error={error}
            onSubmit={(reason) =>
              act(() => api.rejectNotice(shopId, open.notice.id, reason), 'แจ้งกลับร้านแล้ว')
            }
          />
        </Dialog>
      )}
      {open?.type === 'void' && (
        <Dialog title="ยกเลิกการจ่ายนี้" onClose={close}>
          <p>วันหมดอายุจะกลับไปเป็นค่าก่อนบันทึกรายการนี้</p>
          <ReasonForm
            submit="ยกเลิกการจ่าย"
            busy={busy}
            error={error}
            onSubmit={(reason) =>
              act(() => api.voidPayment(shopId, open.payment.id, reason), 'ยกเลิกการจ่ายแล้ว')
            }
          />
        </Dialog>
      )}
      {confirm}
    </>
  );
}

/** การจ่ายที่บันทึกก่อนเวลาโอนไม่เกินนี้อาจเป็นเงินก้อนเดียวกัน เพราะร้านแจ้งช้าและไม่ได้แก้เวลา */
const SAME_MONEY_MS = 7 * 86_400_000;

type NoticeToCheckProps = {
  notice: ShopNotice;
  payments: OperatorShopDetail['payments'];
  busy: boolean;
  onConfirm: () => void;
  onReject: () => void;
};

function NoticeToCheck({ notice, payments, busy, onConfirm, onReject }: NoticeToCheckProps) {
  // ทีมงานอาจบันทึกเงินก้อนนี้เองไปแล้ว ก่อนหรือหลังที่ร้านแจ้ง
  const recorded = payments.find(
    ({ voidedAt, method, recordedAt }) =>
      !voidedAt &&
      method !== 'free' &&
      Date.parse(recordedAt) > Date.parse(notice.transferredAt) - SAME_MONEY_MS,
  );
  return (
    <>
      <Card>
        <Facts
          rows={[
            ['โอนจาก', notice.payerName],
            ['ยอด', `${formatBaht(notice.amountSatang)} บาท`],
            ['เวลาที่แจ้งว่าโอน', momentText(notice.transferredAt)],
            ['ต่ออายุ', PLAN_NAMES[notice.plan]],
            ['ใช้ได้ถึงหลังยืนยัน', dateText(notice.paidUntilIfConfirmed)],
          ]}
        />
      </Card>
      {recorded && (
        <Notice tone="error">
          มีการจ่าย {formatBaht(recorded.amountSatang)} บาท ที่บันทึกเมื่อ {momentText(recorded.recordedAt)}{' '}
          ใกล้กับเวลาโอนนี้ ตรวจว่าไม่ใช่เงินก้อนเดียวกันก่อนยืนยัน
        </Notice>
      )}
      <Notice>เปิดแอปธนาคาร ดูว่าเงินเข้าจริง ชื่อและยอดตรงกัน แล้วค่อยยืนยัน</Notice>
      <Button variant="next" disabled={busy} onClick={onConfirm}>
        เงินเข้าแล้ว ต่ออายุ
      </Button>
      <Button disabled={busy} onClick={onReject}>
        ไม่พบเงิน แจ้งกลับร้าน
      </Button>
    </>
  );
}

type TaskFormProps<Value> = {
  busy: boolean;
  error: string | null;
  onSubmit: (value: Value) => void;
};

function ReasonForm({ submit, busy, error, onSubmit }: TaskFormProps<string> & { submit: string }) {
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string>();
  return (
    <Form
      submit={submit}
      busy={busy}
      error={error}
      onSubmit={() => {
        const result = rejectMembershipNoticeSchema.safeParse({ reason });
        setProblem(fieldErrors(result).reason);
        if (result.success) onSubmit(result.data.reason);
      }}
    >
      <TextField
        label="เหตุผล"
        hint="เจ้าของร้านจะเห็นข้อความนี้"
        autoComplete="off"
        maxLength={200}
        value={reason}
        error={problem}
        onChange={(event) => setReason(event.target.value)}
      />
    </Form>
  );
}

const METHODS = [
  { value: 'transfer', label: 'โอน' },
  { value: 'cash', label: 'เงินสด' },
  { value: 'free', label: 'เพิ่มวันฟรี' },
] as const;

function RecordForm({
  busy,
  error,
  onSubmit,
}: TaskFormProps<Parameters<typeof api.recordPayment>[1]>) {
  // รหัสเดียวตลอดหน้านี้ กดซ้ำหลังเน็ตหลุดจึงได้รายการเดียว
  const [id] = useState(() => crypto.randomUUID());
  const [method, setMethod] = useState<(typeof METHODS)[number]['value']>('transfer');
  const [plan, setPlan] = useState<Plan>('month');
  const [amount, setAmount] = useState('');
  const [time, setTime] = useState(() => toTimeInput(Date.now()));
  const [days, setDays] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const submit = () => {
    const paid = { plan, amountSatang: parsePrice(amount), paidAt: fromTimeInput(time) };
    const result = recordMembershipPaymentSchema.safeParse({
      id,
      method,
      note,
      ...(method === 'free' ? { days: Number(days) } : paid),
    });
    setErrors(fieldErrors(result));
    if (result.success) onSubmit(result.data);
  };

  return (
    <Form submit="บันทึก" busy={busy} error={error} onSubmit={submit}>
      <ChoiceGroup label="วิธีจ่าย" options={METHODS} value={method} onChange={setMethod} />
      {method === 'free' ? (
        <TextField
          label="จำนวนวัน"
          inputMode="numeric"
          autoComplete="off"
          suffix="วัน"
          value={days}
          error={errors.days && 'ใส่จำนวนวัน 1 ถึง 366'}
          onChange={(event) => setDays(event.target.value)}
        />
      ) : (
        <>
          <PlanChoice value={plan} onChange={setPlan} />
          <TextField
            label="ยอดที่ได้รับ"
            inputMode="decimal"
            autoComplete="off"
            suffix="บาท"
            value={amount}
            error={errors.amountSatang && 'ใส่ยอดเป็นตัวเลขที่มากกว่า 0'}
            onChange={(event) => setAmount(event.target.value)}
          />
          <TextField
            label="จ่ายเมื่อ"
            type="datetime-local"
            value={time}
            error={errors.paidAt && 'กรุณาใส่วันและเวลาที่จ่าย'}
            onChange={(event) => setTime(event.target.value)}
          />
        </>
      )}
      <TextField
        label="หมายเหตุ"
        hint="บอกว่าบันทึกเองเพราะอะไร เห็นเฉพาะทีมงาน"
        autoComplete="off"
        maxLength={200}
        value={note}
        error={errors.note}
        onChange={(event) => setNote(event.target.value)}
      />
    </Form>
  );
}
