import {
  checkRecoverySchema,
  linkRecoverySchema,
  type OperatorMemberships,
  type OperatorRecovery,
  type OperatorRecoveryDetail,
  rejectRecoverySchema,
  settleObjectionSchema,
} from '@pos/core';
import { useEffect, useState } from 'react';
import {
  Button,
  Card,
  Checkbox,
  ChoiceGroup,
  Dialog,
  ignoreRepeatTap,
  Notice,
  Snackbar,
  TextField,
} from '../platform/index.ts';
import { ApiError, api } from './api.ts';
import styles from './membership.module.css';
import { Facts, PageHeading } from './membership-parts.tsx';
import { momentText } from './membership-text.ts';
import { useOwnerTask } from './owner-task.tsx';
import { dialText, operatorStatusText } from './recovery-text.ts';
import { Form, fieldErrors, onlyDigits } from './screen.tsx';

type PageProps = {
  prompt: { title: string; text: string };
  onBack: () => void;
  onEnded: () => void;
};
type OwnerTask = ReturnType<typeof useOwnerTask>;

/** ทีมงานตรวจคำขอกู้ร้าน ขั้นตอนอยู่ใน spec A7 */
export function OperatorRecoveryPage({ prompt, onBack, onEnded }: PageProps) {
  const [list, setList] = useState<OperatorRecovery[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const { busy, error, run, confirm } = useOwnerTask(onEnded, prompt);
  const load = () => run(async () => setList(await api.operatorRecoveries()));
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดใหม่ทุกครั้งที่กลับมาที่รายการ
  useEffect(() => {
    if (!openId) load();
  }, [openId]);

  if (openId) {
    return (
      <RecoveryDetail
        id={openId}
        prompt={prompt}
        onEnded={onEnded}
        onBack={(done) => {
          setMessage(done ?? null);
          setOpenId(null);
        }}
      />
    );
  }
  return (
    <>
      <PageHeading onBack={onBack}>คำขอกู้ร้าน</PageHeading>
      <Snackbar message={message} />
      {error && <Notice tone="error">{error}</Notice>}
      {!list && !error && <p role="status">กำลังเปิดคำขอ</p>}
      {list?.length === 0 && <p>ไม่มีคำขอที่ค้างอยู่</p>}
      {list && list.length > 0 && (
        <Card>
          <ul className={styles.rows}>
            {list.map((item) => (
              <li key={item.id}>
                <Button
                  variant="plain"
                  onClick={({ nativeEvent }) => {
                    ignoreRepeatTap(nativeEvent);
                    setMessage(null);
                    setOpenId(item.id);
                  }}
                >
                  <span className={styles.row}>
                    <strong>{item.shop?.name ?? dialText(item.newPhone)}</strong>
                    <span>{operatorStatusText(item)}</span>
                    <span>เปิดเมื่อ {momentText(item.openedAt)}</span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Button disabled={busy} onClick={load}>
        โหลดรายการใหม่
      </Button>
      {confirm}
    </>
  );
}

type RecoveryDetailProps = {
  id: string;
  prompt: PageProps['prompt'];
  onEnded: () => void;
  /** `done` คือสิ่งที่เพิ่งทำจนคำขอจบ */
  onBack: (done?: string) => void;
};

function RecoveryDetail({ id, prompt, onEnded, onBack }: RecoveryDetailProps) {
  const [detail, setDetail] = useState<OperatorRecoveryDetail | null>(null);
  const [isRejecting, setIsRejecting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const task = useOwnerTask(onEnded, prompt);
  const { busy, error, run, clearError, confirm } = task;
  const load = () => run(async () => setDetail(await api.operatorRecovery(id)));
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    load();
  }, []);

  const attempt = (work: () => Promise<void>) =>
    run(async () => {
      setMessage(null);
      try {
        await work();
      } catch (caught) {
        // จำนวนครั้งที่เหลือเปลี่ยน หรือทีมงานคนอื่นทำไปแล้ว
        const latest = await api.operatorRecovery(id).catch((failed) => failed);
        if (latest instanceof ApiError && latest.code === 'recovery_closed') {
          onBack('คำขอนี้จบแล้ว');
          return;
        }
        if (!(latest instanceof Error)) setDetail(latest);
        throw caught;
      }
    });
  const act = (work: () => Promise<OperatorRecoveryDetail>, done: string) =>
    attempt(async () => {
      setDetail(await work());
      setMessage(done);
    });

  if (!detail) {
    return (
      <>
        <PageHeading onBack={() => onBack()}>ตรวจคำขอกู้ร้าน</PageHeading>
        {error ? (
          <>
            <Notice tone="error">{error}</Notice>
            <Button onClick={load}>ลองใหม่</Button>
          </>
        ) : (
          <p role="status">กำลังเปิดคำขอ</p>
        )}
        {confirm}
      </>
    );
  }

  const { shop, device, status, isChecked } = detail;
  return (
    <>
      <PageHeading onBack={() => onBack()}>{shop?.name ?? 'ตรวจคำขอกู้ร้าน'}</PageHeading>
      <Snackbar message={message} />
      <Notice icon={status === 'objected' ? 'warning' : 'ok'}>
        <strong>{operatorStatusText(detail)}</strong>
        {detail.effectiveAt && ` มีผลได้หลัง ${momentText(detail.effectiveAt)}`}
      </Notice>
      <DetailFacts detail={detail} />
      {device?.revokedAt && (
        <Notice>เครื่องที่เปิดคำขอถูกถอดจากร้านแล้วเมื่อ {momentText(device.revokedAt)}</Notice>
      )}
      {error && !isRejecting && <Notice tone="error">{error}</Notice>}
      {!shop && (
        <LinkShop
          task={task}
          onSubmit={(input) => act(() => api.linkRecovery(id, input), 'เลือกร้านแล้ว')}
        />
      )}
      {shop && !isChecked && (
        <CheckForm
          busy={busy}
          attemptsLeft={detail.attemptsLeft}
          onSubmit={(input) => act(() => api.checkRecovery(id, input), 'ชื่อตรงแล้ว')}
        />
      )}
      {status === 'checked' && (
        <ApproveForm
          days={detail.hasDevice ? 7 : 14}
          task={task}
          onSubmit={(codes) =>
            act(() => api.approveRecovery(id, codes), 'อนุมัติแล้ว และส่ง SMS บอกทั้งสองเบอร์')
          }
        />
      )}
      {status === 'objected' && isChecked && (
        <SettleForm
          detail={detail}
          task={task}
          onSubmit={(input) =>
            attempt(async () => {
              const { status: result } = await api.settleRecovery(id, input);
              if (result === 'rejected') onBack('ผู้คัดค้านเป็นเจ้าของ ปิดคำขอแล้ว');
              else {
                setDetail(await api.operatorRecovery(id));
                setMessage('ตัดสินแล้ว คำขอเดินต่อ');
              }
            })
          }
        />
      )}
      <Button
        variant="danger"
        disabled={busy}
        onClick={() => {
          clearError();
          setIsRejecting(true);
        }}
      >
        ปฏิเสธคำขอ
      </Button>
      {isRejecting && (
        <Dialog title="ปฏิเสธคำขอ" onClose={() => setIsRejecting(false)}>
          <RejectForm
            busy={busy}
            error={error}
            onSubmit={(reason) =>
              attempt(async () => {
                await api.rejectRecovery(id, reason);
                onBack('ปฏิเสธคำขอแล้ว');
              })
            }
          />
        </Dialog>
      )}
      {confirm}
    </>
  );
}

function DetailFacts({ detail }: { detail: OperatorRecoveryDetail }) {
  const { device, phoneChanges, evidence } = detail;
  return (
    <Card>
      <Facts
        rows={[
          ['โทรหาผู้ขอที่เบอร์นี้เท่านั้น', dialText(detail.newPhone)],
          ['เปิดคำขอเมื่อ', momentText(detail.openedAt)],
          ['เครื่องที่เปิด', device ? device.label : 'ไม่มี เครื่องหาย'],
          ...(device ? ([['จับคู่เมื่อ', momentText(device.enrolledAt)]] as const) : []),
          ...phoneChanges.map(
            (change) =>
              [
                `เปลี่ยนเบอร์ ${momentText(change.changedAt)}`,
                `${change.oldPhoneEnd} เป็น ${change.newPhoneEnd}`,
              ] as const,
          ),
          ...(detail.linkReason ? ([['เหตุผลที่เลือกร้านนี้', detail.linkReason]] as const) : []),
          ...evidence.map((item, index) => [`หลักฐานที่ ${index + 1}`, item] as const),
        ]}
      />
    </Card>
  );
}

const STEPS = (
  <Notice>
    <strong>ระหว่างวิดีโอคอล</strong> ให้ปิดเลขบัตร ศาสนา และที่อยู่ไว้ ห้ามบอกใบ้ชื่อ และห้ามถ่ายภาพหน้าจอ
    ถ้าไม่แน่ใจให้ปฏิเสธ
  </Notice>
);

type Seen = { live: boolean; faceMatches: boolean; name: string };
const NOTHING_SEEN: Seen = { live: false, faceMatches: false, name: '' };

/** สิ่งที่ทีมงานเห็นจากวิดีโอคอล ใช้ทั้งผู้ขอและผู้คัดค้าน */
function SeenFields({
  value,
  errors,
  onChange,
}: {
  value: Seen;
  errors: Record<string, string>;
  onChange: (value: Seen) => void;
}) {
  return (
    <>
      <Checkbox
        label="หันหน้าซ้ายขวา เอามือผ่านหน้า และเอียงบัตรแล้ว ภาพไม่ผิดปกติ"
        checked={value.live}
        error={errors.live}
        onChange={(live) => onChange({ ...value, live })}
      />
      <Checkbox
        label="หน้าตรงกับบัตร และบัตรยังไม่หมดอายุ"
        checked={value.faceMatches}
        error={errors.faceMatches}
        onChange={(faceMatches) => onChange({ ...value, faceMatches })}
      />
      <TextField
        label="ชื่อ-นามสกุลบนบัตร"
        hint="พิมพ์ตามบัตร ระบบเทียบให้และไม่เก็บชื่อที่พิมพ์"
        autoComplete="off"
        value={value.name}
        error={errors.name}
        onChange={(event) => onChange({ ...value, name: event.target.value })}
      />
    </>
  );
}

type CheckInput = Parameters<typeof api.checkRecovery>[1];
type CheckFormProps = {
  busy: boolean;
  attemptsLeft: number;
  onSubmit: (input: CheckInput) => void;
};

function CheckForm({ busy, attemptsLeft, onSubmit }: CheckFormProps) {
  const [code, setCode] = useState('');
  const [seen, setSeen] = useState(NOTHING_SEEN);
  const [errors, setErrors] = useState<Record<string, string>>({});
  if (attemptsLeft === 0) {
    return <Notice tone="error">ตรวจครบ 5 ครั้งแล้ว ต้องปฏิเสธคำขอนี้ เจ้าของเปิดคำขอใหม่ได้</Notice>;
  }
  return (
    <Card>
      <Form
        submit="ตรวจชื่อ"
        busy={busy}
        onSubmit={() => {
          const result = checkRecoverySchema.safeParse({ code, ...seen });
          setErrors(fieldErrors(result));
          if (result.success) onSubmit(result.data);
        }}
      >
        <h2>ตรวจผู้ขอ</h2>
        {STEPS}
        <TextField
          label="เลขคำขอที่ผู้ขออ่านให้ฟัง"
          inputMode="numeric"
          autoComplete="off"
          value={code}
          error={errors.code}
          onChange={(event) => setCode(onlyDigits(event.target.value, 8))}
        />
        <SeenFields value={seen} errors={errors} onChange={setSeen} />
        <p>ลองได้อีก {attemptsLeft} ครั้ง</p>
      </Form>
    </Card>
  );
}

type Codes = { challengeId: string; code: string };

/** รหัส SMS ของทีมงาน ใช้ได้เรื่องเดียว */
function useApproval({ busy, run }: Pick<OwnerTask, 'busy' | 'run'>) {
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const send = () =>
    run(async () => {
      setChallengeId((await api.recoveryApprovalCode()).challengeId);
      setCode('');
    });
  const fields = challengeId ? (
    <>
      <TextField
        label="รหัสอนุมัติจาก SMS"
        hint="ส่งไปที่เบอร์ของคุณแล้ว ใช้ได้ 5 นาที"
        inputMode="numeric"
        autoComplete="one-time-code"
        value={code}
        onChange={(event) => setCode(onlyDigits(event.target.value, 6))}
      />
      <Button disabled={busy} onClick={send}>
        ส่งรหัสใหม่
      </Button>
    </>
  ) : (
    <Button disabled={busy} onClick={send}>
      ส่งรหัสอนุมัติไปเบอร์ของฉัน
    </Button>
  );
  const codes: Codes | null = challengeId && code.length === 6 ? { challengeId, code } : null;
  return { fields, codes };
}

type ApproveFormProps = { days: number; task: OwnerTask; onSubmit: (codes: Codes) => void };

function ApproveForm({ days, task, onSubmit }: ApproveFormProps) {
  const { fields, codes } = useApproval(task);
  return (
    <Card>
      <Form
        submit="อนุมัติ"
        busy={task.busy}
        disabled={!codes}
        onSubmit={() => codes && onSubmit(codes)}
      >
        <h2>อนุมัติคำขอ</h2>
        <p>อนุมัติแล้วรออีก {days} วันจึงรับร้านได้ ระหว่างนั้นเบอร์ปัจจุบันของร้านคัดค้านได้</p>
        {fields}
      </Form>
    </Card>
  );
}

const RESULTS = [
  { value: 'passed', label: 'ผ่านการเทียบหน้า' },
  { value: 'failed', label: 'ไม่ผ่าน' },
  { value: 'absent', label: 'ไม่มาตรวจ' },
] as const;

type SettleFormProps = {
  detail: OperatorRecoveryDetail;
  task: OwnerTask;
  onSubmit: (input: Parameters<typeof api.settleRecovery>[1]) => void;
};

function SettleForm({ detail, task, onSubmit }: SettleFormProps) {
  const { fields, codes } = useApproval(task);
  const [result, setResult] = useState<(typeof RESULTS)[number]['value']>('passed');
  const [seen, setSeen] = useState(NOTHING_SEEN);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { currentPhone, absentFrom } = detail;
  const isEarly = absentFrom !== null && Date.now() < Date.parse(absentFrom);
  return (
    <Card>
      <Form
        submit="ตัดสิน"
        busy={task.busy}
        disabled={!codes || (result === 'absent' && isEarly)}
        onSubmit={() => {
          const checked = settleObjectionSchema.safeParse({
            ...codes,
            result,
            ...(result === 'passed' ? seen : { reason }),
          });
          setErrors(fieldErrors(checked));
          if (checked.success) onSubmit(checked.data);
        }}
      >
        <h2>ตรวจผู้คัดค้าน</h2>
        {currentPhone && <p>โทรหาผู้คัดค้านที่ {dialText(currentPhone)} แล้ววิดีโอคอลด้วยขั้นตอนเดียวกัน</p>}
        <ChoiceGroup label="ผลการตรวจ" options={RESULTS} value={result} onChange={setResult} />
        {result === 'passed' ? (
          <>
            {STEPS}
            <SeenFields value={seen} errors={errors} onChange={setSeen} />
            <p>ถ้าชื่อตรงทั้งสองฝ่าย ระบบให้ฝ่ายที่บันทึกชื่อไว้ก่อน</p>
          </>
        ) : (
          <TextField
            label="เหตุผล"
            hint="เห็นเฉพาะทีมงาน"
            autoComplete="off"
            value={reason}
            error={errors.reason}
            onChange={(event) => setReason(event.target.value)}
          />
        )}
        {result === 'absent' && isEarly && (
          <Notice>เลือกข้อนี้ได้ตั้งแต่ {momentText(absentFrom)} เพื่อให้เวลาผู้คัดค้านครบ 3 วัน</Notice>
        )}
        {fields}
      </Form>
    </Card>
  );
}

type LinkShopProps = {
  task: OwnerTask;
  onSubmit: (input: Parameters<typeof api.linkRecovery>[1]) => void;
};

/** เครื่องหายด้วย ทีมงานเลือกร้านจากสิ่งที่ผู้ขอบอก */
function LinkShop({ task, onSubmit }: LinkShopProps) {
  const [search, setSearch] = useState('');
  const [shops, setShops] = useState<OperatorMemberships['shops'] | null>(null);
  const [shop, setShop] = useState<OperatorMemberships['shops'][number] | null>(null);
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState(['', '']);
  const [errors, setErrors] = useState<Record<string, string>>({});
  if (!shop) {
    return (
      <Card>
        <form
          className={styles.stack}
          onSubmit={(event) => {
            event.preventDefault();
            const name = search.trim();
            if (!name) return;
            task.run(async () => setShops((await api.operatorMemberships(name)).shops));
          }}
        >
          <h2>เลือกร้านของผู้ขอ</h2>
          <TextField
            label="ค้นชื่อร้าน"
            icon="search"
            type="search"
            autoComplete="off"
            maxLength={120}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Button type="submit" disabled={task.busy}>
            ค้นหาร้าน
          </Button>
        </form>
        {shops?.length === 0 && <p>ไม่พบร้านนี้</p>}
        <ul className={styles.rows}>
          {shops?.map((item) => (
            <li key={item.id}>
              <Button variant="plain" onClick={() => setShop(item)}>
                {item.name}
              </Button>
            </li>
          ))}
        </ul>
      </Card>
    );
  }
  return (
    <Card>
      <div className={styles.stack}>
        <Form
          submit="ผูกคำขอกับร้านนี้"
          busy={task.busy}
          onSubmit={() => {
            const result = linkRecoverySchema.safeParse({ shopId: shop.id, reason, evidence });
            const found = fieldErrors(result);
            setErrors(found);
            if (result.success) onSubmit(result.data);
          }}
        >
          <h2>{shop.name}</h2>
          <Notice>เลือกแล้วเปลี่ยนร้านไม่ได้ และระบบจะส่ง SMS บอกเบอร์ปัจจุบันของร้าน</Notice>
          <TextField
            label="ทำไมจึงเชื่อว่าเป็นร้านนี้"
            autoComplete="off"
            value={reason}
            error={errors.reason}
            onChange={(event) => setReason(event.target.value)}
          />
          {evidence.map((item, index) => (
            <TextField
              // biome-ignore lint/suspicious/noArrayIndexKey: จำนวนช่องคงที่
              key={index}
              label={`หลักฐานเสริมที่ ${index + 1}`}
              hint={index === 0 ? 'เช่น ยอดขายวันล่าสุดที่จำได้ ห้ามใส่เลขบัตรหรือที่อยู่' : undefined}
              autoComplete="off"
              value={item}
              error={errors[index]}
              onChange={(event) =>
                setEvidence(evidence.map((old, at) => (at === index ? event.target.value : old)))
              }
            />
          ))}
        </Form>
        <Button disabled={task.busy} onClick={() => setShop(null)}>
          เลือกร้านอื่น
        </Button>
      </div>
    </Card>
  );
}

type RejectFormProps = {
  busy: boolean;
  error: string | null;
  onSubmit: (reason: string) => void;
};

function RejectForm({ busy, error, onSubmit }: RejectFormProps) {
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string>();
  return (
    <Form
      submit="ปฏิเสธคำขอ"
      busy={busy}
      error={error}
      onSubmit={() => {
        const result = rejectRecoverySchema.safeParse({ reason });
        setProblem(fieldErrors(result).reason);
        if (result.success) onSubmit(result.data.reason);
      }}
    >
      <TextField
        label="เหตุผล"
        hint="เห็นเฉพาะทีมงาน ห้ามใส่ชื่อหรือเลขบัตร"
        autoComplete="off"
        value={reason}
        error={problem}
        onChange={(event) => setReason(event.target.value)}
      />
    </Form>
  );
}
