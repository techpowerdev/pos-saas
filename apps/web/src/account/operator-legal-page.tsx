import {
  addDays,
  effectiveOnProblem,
  type LegalEdition,
  type OperatorLegal,
  type PublishLegal,
  publishLegalSchema,
} from '@pos/core';
import { useEffect, useState } from 'react';
import {
  Button,
  Card,
  dateText,
  ignoreRepeatTap,
  Notice,
  Snackbar,
  TextAreaField,
  TextField,
} from '../platform/index.ts';
import { ApiError, api } from './api.ts';
import { LEGAL_DOCUMENTS, LegalLinks } from './legal-document.tsx';
import styles from './membership.module.css';
import { Facts, PageHeading } from './membership-parts.tsx';
import { momentText } from './membership-text.ts';
import { useOwnerTask } from './owner-task.tsx';
import { FirstStepForm, fieldErrors } from './screen.tsx';

type Draft = Omit<PublishLegal, 'lastEdition'>;
type PageProps = {
  prompt: { title: string; text: string };
  onBack: () => void;
  onEnded: () => void;
};
const STATUS_NAMES = { scheduled: 'รอเริ่มใช้', current: 'ใช้อยู่', replaced: 'ถูกแทนแล้ว' };

function checkDraft(draft: Draft, { latest, today }: OperatorLegal): Record<string, string> {
  const result = publishLegalSchema.safeParse({ ...draft, lastEdition: latest?.edition ?? 0 });
  const errors = fieldErrors(result);
  const problem = effectiveOnProblem(draft.effectiveOn, today);
  if (!errors.effectiveOn && problem) errors.effectiveOn = problem;
  return errors;
}

/** ทีมงานประกาศข้อตกลงฉบับใหม่ ฉบับที่ประกาศแล้วแก้ไม่ได้ */
export function OperatorLegalPage({ prompt, onBack, onEnded }: PageProps) {
  const [legal, setLegal] = useState<OperatorLegal | null>(null);
  const [step, setStep] = useState<'list' | 'form' | 'preview'>('list');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const { busy, error, run, clearError, confirm } = useOwnerTask(onEnded, prompt);
  const load = () => run(async () => setLegal(await api.operatorLegal()));
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    load();
  }, []);

  const latest = legal?.latest ?? null;
  const edition = (latest?.edition ?? 0) + 1;
  const go = (next: typeof step) => {
    clearError();
    setMessage(null);
    setStep(next);
  };
  const publish = (values: Draft) =>
    run(async () => {
      try {
        setLegal(await api.publishLegal({ ...values, lastEdition: edition - 1 }));
      } catch (caught) {
        if (caught instanceof ApiError && caught.code === 'legal_outdated') {
          // เก็บข้อความที่พิมพ์ไว้ แต่ต้องผ่านหน้าแก้และหน้าตัวอย่างใหม่
          setLegal(await api.operatorLegal());
          setStep('form');
        }
        throw caught;
      }
      setDraft(null);
      setStep('list');
      setMessage(`ประกาศฉบับที่ ${edition} แล้ว`);
    });

  if (legal && step === 'form' && draft) {
    const change = (part: Partial<Draft>) => setDraft({ ...draft, ...part });
    return (
      <>
        <PageHeading onBack={() => go('list')}>{`ประกาศฉบับที่ ${edition}`}</PageHeading>
        {error && <Notice tone="error">{error}</Notice>}
        <FirstStepForm
          onNext={() => {
            const found = checkDraft(draft, legal);
            setErrors(found);
            const isValid = Object.keys(found).length === 0;
            if (isValid) go('preview');
            return isValid;
          }}
        >
          {LEGAL_DOCUMENTS.map(([key, name]) => (
            <TextAreaField
              key={key}
              label={name}
              autoComplete="off"
              spellCheck={false}
              value={draft[key]}
              error={errors[key]}
              onChange={(event) => change({ [key]: event.target.value })}
            />
          ))}
          <TextField
            label="วันเริ่มใช้"
            type="date"
            hint="เริ่มใช้ตั้งแต่ต้นวันตามเวลาไทย"
            min={legal.today}
            max={addDays(legal.today, 365)}
            value={draft.effectiveOn}
            error={errors.effectiveOn}
            onChange={(event) => change({ effectiveOn: event.target.value })}
          />
        </FirstStepForm>
        {confirm}
      </>
    );
  }

  if (legal && step === 'preview' && draft) {
    // แสดงข้อความหลังตัดช่องว่างหัวท้ายแบบเดียวกับที่จะบันทึก
    const { lastEdition: _, ...values } = publishLegalSchema.parse({ ...draft, lastEdition: 0 });
    const preview: LegalEdition = { ...values, edition };
    const skipped = legal.editions.filter(
      ({ status, effectiveOn }) => status === 'scheduled' && effectiveOn >= values.effectiveOn,
    );
    return (
      <>
        <PageHeading onBack={() => go('form')}>ตรวจก่อนประกาศ</PageHeading>
        <Card>
          <Facts
            rows={[
              ['ฉบับที่', edition],
              ['เริ่มใช้', dateText(values.effectiveOn)],
            ]}
          />
          <LegalLinks edition={preview} />
        </Card>
        <Notice>
          ประกาศแล้วแก้หรือลบไม่ได้ ถ้าผิดต้องประกาศฉบับใหม่แทน
          {values.effectiveOn === legal.today && ' ฉบับนี้เริ่มใช้ทันทีที่ประกาศ'}
        </Notice>
        {skipped.length > 0 && (
          <Notice>
            ใช้แทนฉบับที่ {skipped.map((item) => item.edition).join(', ')} ที่รอเริ่มใช้ ฉบับนั้นจะไม่ถูกใช้
          </Notice>
        )}
        {legal.editions.some(({ status }) => status === 'current') && (
          <Notice tone="error">
            แอปยังไม่แจ้งร้านเดิมเมื่อมีฉบับใหม่ ฉบับนี้จะมีผลเฉพาะร้านที่สมัครใหม่ ต้องแจ้งร้านเดิมด้วยวิธีอื่น
          </Notice>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        <Button variant="commit-danger" disabled={busy} onClick={() => publish(values)}>
          {busy ? 'กำลังทำ' : `ประกาศฉบับที่ ${edition}`}
        </Button>
        {confirm}
      </>
    );
  }

  return (
    <>
      <PageHeading onBack={onBack}>ข้อตกลงและนโยบาย</PageHeading>
      <Snackbar message={message} />
      {error && <Notice tone="error">{error}</Notice>}
      {!legal && !error && <p role="status">กำลังเปิดข้อตกลง</p>}
      {!legal && error && <Button onClick={load}>ลองใหม่</Button>}
      {legal && (
        <>
          {latest ? (
            <Card>
              <h2>ฉบับที่ประกาศแล้ว</h2>
              <ul className={styles.rows}>
                {legal.editions.map((item) => (
                  <li key={item.edition}>
                    <span className={styles.row}>
                      <strong>
                        ฉบับที่ {item.edition} ({STATUS_NAMES[item.status]})
                      </strong>
                      <span>เริ่มใช้ {dateText(item.effectiveOn)}</span>
                      <span>
                        ประกาศโดย {item.publishedBy} เมื่อ {momentText(item.publishedAt)}
                      </span>
                      {item.edition === latest.edition && <LegalLinks edition={latest} />}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          ) : (
            <Notice>ยังไม่ประกาศฉบับแรก บนโดเมนจริงจึงยังไม่เปิดรับสมัครร้านใหม่</Notice>
          )}
          <Button
            variant="next"
            onClick={({ nativeEvent }) => {
              ignoreRepeatTap(nativeEvent);
              setDraft(
                draft ?? {
                  terms: latest?.terms ?? '',
                  dataProcessing: latest?.dataProcessing ?? '',
                  privacy: latest?.privacy ?? '',
                  effectiveOn: '',
                },
              );
              setErrors({});
              go('form');
            }}
          >
            ประกาศฉบับใหม่
          </Button>
        </>
      )}
      {confirm}
    </>
  );
}
