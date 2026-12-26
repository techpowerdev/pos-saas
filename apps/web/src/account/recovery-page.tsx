import { type RecoveryStatus, recoveryPhoneSchema } from '@pos/core';
import { type ReactNode, useEffect, useState } from 'react';
import { Button, Card, Notice, TextField } from '../platform/index.ts';
import styles from './account.module.css';
import { ApiError, api } from './api.ts';
import { momentText } from './membership-text.ts';
import { useNewPin } from './new-pin.tsx';
import { groupedCode, requestText } from './recovery-text.ts';
import { Form, fieldErrors, onlyDigits, Screen, useTask } from './screen.tsx';

type Codes = { challengeId: string; code: string };
type Mine = NonNullable<RecoveryStatus['mine']>;

type RecoveryPageProps = {
  /**
   * device = เครื่องขายที่จับคู่อยู่, revoked = เครื่องที่ถูกถอด
   * phone = เข้าใช้ด้วยเบอร์ใหม่บนเครื่องส่วนตัว
   */
  on: 'device' | 'revoked' | 'phone';
  backLabel: string;
  onBack: () => void;
  /** เครื่องที่ถูกถอดต้องเข้าใช้ด้วยเบอร์ใหม่ก่อนรับร้าน */
  onSignIn?: () => void;
  /** เบอร์ที่คำขอไม่ผ่านยังเปิดร้านใหม่ได้ */
  onCreateShop?: () => void;
  onCompleted: (openedAt: string) => Promise<void>;
};

/** ขอร้านคืนเมื่อรับ SMS ที่เบอร์เจ้าของไม่ได้แล้ว จนถึงรับร้าน (spec A7) */
export function RecoveryPage(props: RecoveryPageProps) {
  const { on, backLabel, onBack } = props;
  const [status, setStatus] = useState<RecoveryStatus | null>(null);
  /** ทีมงานไม่อนุมัติแล้วเลือกขอใหม่ */
  const [isNew, setIsNew] = useState(false);
  const [isTaking, setIsTaking] = useState(false);
  const [isEnded, setIsEnded] = useState(false);
  const { busy, error, run } = useTask();

  const load = () => run(async () => setStatus(await api.recovery()));
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    load();
  }, []);
  const back = <Button onClick={onBack}>{backLabel}</Button>;

  if (isEnded) {
    return (
      <Screen
        title="คำขอนี้จบแล้ว"
        lead="ถ้าเพิ่งกดรับร้านคืน ร้านอาจย้ายมาเบอร์ใหม่แล้ว ลองเข้าใช้ด้วยเบอร์ใหม่และ PIN ใหม่"
      >
        {back}
      </Screen>
    );
  }
  if (!status) {
    return (
      <Screen title="เบอร์เจ้าของใช้ไม่ได้แล้ว">
        {error ? (
          <>
            <Notice tone="error">{error}</Notice>
            <Button variant="next" disabled={busy} onClick={load}>
              ลองใหม่
            </Button>
          </>
        ) : (
          <p role="status">กำลังเปิดคำขอ</p>
        )}
        {back}
      </Screen>
    );
  }

  const { mine } = status;
  if (!mine || (mine.status === 'rejected' && isNew)) {
    const onOpened = (next: RecoveryStatus) => {
      setIsNew(false);
      setStatus(next);
    };
    return on === 'phone' ? (
      <OpenWithoutDevice back={back} onOpened={onOpened} />
    ) : (
      <OpenFromDevice back={back} onOpened={onOpened} />
    );
  }

  if (isTaking) {
    return (
      <TakeShop
        needsCode={on === 'device'}
        newPhoneEnd={mine.newPhoneEnd}
        onCompleted={props.onCompleted}
        onLatest={(latest) => {
          setStatus(latest);
          setIsTaking(false);
          if (!latest.mine) setIsEnded(true);
        }}
        onBack={() => setIsTaking(false)}
      />
    );
  }

  const { title, detail } = requestText(mine);
  const isApproved = mine.effectiveAt !== null;
  return (
    <Screen title={title} lead={detail}>
      {mine.code && !isApproved && <RequestCode code={mine.code} />}
      {on !== 'phone' && mine.status !== 'rejected' && (
        <Notice icon="ok">
          {on === 'device'
            ? 'เครื่องนี้ยังขายได้ตามปกติ'
            : 'เก็บเครื่องนี้ไว้ และอย่าล้างข้อมูลเบราว์เซอร์จนกว่าจะได้ร้านคืน'}
        </Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      <NextStep
        mine={mine}
        on={on}
        busy={busy}
        onTake={() => setIsTaking(true)}
        onNew={() => setIsNew(true)}
        onReload={load}
        onSignIn={props.onSignIn}
      />
      {mine.status !== 'rejected' && (
        <p className={styles.detail}>คำขอนี้หมดอายุ {momentText(mine.expiresAt)}</p>
      )}
      {mine.status === 'rejected' && props.onCreateShop && (
        <Button onClick={props.onCreateShop}>สมัครร้านใหม่ด้วยเบอร์นี้</Button>
      )}
      {back}
      {mine.status !== 'rejected' && (on === 'phone' || !isApproved) && (
        <Button
          variant="danger"
          disabled={busy}
          onClick={() => run(async () => setStatus(await api.cancelRecovery()))}
        >
          ยกเลิกคำขอ
        </Button>
      )}
    </Screen>
  );
}

const RequestCode = ({ code }: { code: string }) => (
  <Card>
    <p className={styles.detail}>เลขคำขอ</p>
    <p className={styles.code}>{groupedCode(code)}</p>
    <p>อ่านเลขนี้ให้ทีมงานฟังตอนวิดีโอคอลเท่านั้น อย่าส่งให้คนอื่น</p>
  </Card>
);

type NextStepProps = {
  mine: Mine;
  on: RecoveryPageProps['on'];
  busy: boolean;
  onTake: () => void;
  onNew: () => void;
  onReload: () => void;
  onSignIn: (() => void) | undefined;
};

function NextStep({ mine, on, busy, onTake, onNew, onReload, onSignIn }: NextStepProps) {
  if (mine.status === 'rejected') {
    return (
      <Button variant="next" onClick={onNew}>
        เปิดคำขอใหม่
      </Button>
    );
  }
  if (mine.status !== 'ready') {
    return (
      <Button disabled={busy} onClick={onReload}>
        ดูสถานะล่าสุด
      </Button>
    );
  }
  if (on === 'device' || mine.canComplete) {
    return (
      <>
        <Notice>
          <strong>เบอร์เดิมจะเข้าร้านนี้ไม่ได้อีก</strong> ขั้นต่อไปคือตั้ง PIN ใหม่ แล้วตรวจรายการเครื่องขาย
        </Notice>
        <Button variant="next" onClick={onTake}>
          รับร้านคืน
        </Button>
      </>
    );
  }
  return (
    <>
      <p>เข้าใช้ด้วยเบอร์ใหม่ที่ลงท้าย {mine.newPhoneEnd} เพื่อรับร้านคืน</p>
      {onSignIn && (
        <Button variant="next" onClick={onSignIn}>
          เข้าใช้ด้วยเบอร์ใหม่
        </Button>
      )}
    </>
  );
}

const PrepareNotice = ({ days }: { days: number }) => (
  <Notice>
    <strong>เตรียมบัตรประชาชน</strong> ทีมงานจะโทรไปเบอร์ใหม่เพื่อนัดวิดีโอคอล ชื่อบนบัตรต้องตรงกับชื่อที่บันทึกไว้ในร้าน
    ตรวจผ่านแล้วรออีก {days} วัน
  </Notice>
);
const SIM_TEXT = 'ถ้ายังขอซิมใหม่เบอร์เดิมได้ ให้ขอจากค่ายมือถือก่อน เร็วกว่าวิธีนี้';

type OpenProps = { back: ReactNode; onOpened: (status: RecoveryStatus) => void };

function OpenFromDevice({ back, onOpened }: OpenProps) {
  const code = useNewPhoneCode();
  const { busy, error, errorCode, run } = useCodedTask();
  return (
    <Screen title="เบอร์เจ้าของใช้ไม่ได้แล้ว" lead={SIM_TEXT}>
      <Form
        submit={code.isSent ? 'ส่งคำขอ' : 'ส่งรหัสไปเบอร์ใหม่'}
        busy={busy}
        disabled={!code.isReady}
        error={error}
        onSubmit={() =>
          run(async () => {
            const codes = await code.next();
            if (codes) onOpened(await api.openRecovery(codes));
          })
        }
      >
        {code.fields}
        {!code.isSent && <PrepareNotice days={7} />}
        {errorCode === 'recovery_limit' && (
          <Notice>
            ยังขอได้จากมือถือที่ใส่ซิมใหม่ เปิดแอปนี้แล้วเลือก “เบอร์เจ้าของใช้ไม่ได้แล้ว” วิธีนั้นรอ 14 วันหลังตรวจผ่าน
          </Notice>
        )}
      </Form>
      {code.isSent && (
        <Button disabled={busy} onClick={code.reset}>
          แก้เบอร์ใหม่ หรือส่งรหัสใหม่
        </Button>
      )}
      {back}
    </Screen>
  );
}

function OpenWithoutDevice({ back, onOpened }: OpenProps) {
  const { busy, error, run } = useTask();
  return (
    <Screen title="ขอร้านคืนด้วยเบอร์นี้" lead={SIM_TEXT}>
      <Notice icon="ok">
        <strong>ยังมีเครื่องขายของร้านอยู่ไหม</strong> ถ้ามี ให้เปิดคำขอที่เครื่องนั้นแทน เร็วกว่า โดยแตะ “ลืม PIN”
        ของเจ้าของ แล้วเลือก “เบอร์เจ้าของใช้ไม่ได้แล้ว”
      </Notice>
      <PrepareNotice days={14} />
      <Form
        submit="เครื่องหายด้วย ขอร้านคืน"
        busy={busy}
        error={error}
        onSubmit={() => run(async () => onOpened(await api.openRecoveryWithoutDevice()))}
      />
      {back}
    </Screen>
  );
}

type TakeShopProps = {
  /** เครื่องขายใช้ร่วมกันหลายคน จึงต้องยืนยันเบอร์ใหม่อีกครั้ง */
  needsCode: boolean;
  newPhoneEnd: string;
  onCompleted: (openedAt: string) => Promise<void>;
  /** สถานะล่าสุดเมื่อคำขอเปลี่ยนไปจากที่จอแสดง */
  onLatest: (status: RecoveryStatus) => void;
  onBack: () => void;
};

function TakeShop({ needsCode, newPhoneEnd, onCompleted, onLatest, onBack }: TakeShopProps) {
  const code = useNewPhoneCode();
  const newPin = useNewPin('owner');
  const { busy, error, run } = useTask();
  const asksPin = !needsCode || code.isSent;

  const submit = () => {
    if (!asksPin) return run(async () => void (await code.next()));
    const pin = newPin.check();
    if (!pin) return;
    run(async () => {
      const codes = needsCode ? await code.next() : null;
      try {
        const { openedAt } = await api.completeRecovery({ pin, ...(codes && { proof: codes }) });
        await onCompleted(openedAt);
      } catch (caught) {
        // กดซ้ำหลังคำตอบแรกหาย รหัสถูกใช้ไปแล้วและคำขอจบแล้ว
        const failed = caught instanceof ApiError ? caught.code : '';
        if (!['recovery_not_ready', 'otp_expired'].includes(failed)) throw caught;
        const latest = await api.recovery();
        // รหัสหมดอายุเองขณะที่คำขอยังพร้อม ให้ขอรหัสใหม่ตรงนี้
        if (failed === 'otp_expired' && latest.mine?.status === 'ready') throw caught;
        onLatest(latest);
      }
    });
  };
  return (
    <Screen
      title="รับร้านคืน"
      lead={asksPin ? 'ตั้ง PIN เจ้าของใหม่ เพราะอาจมีคนอื่นรู้ PIN เดิม' : 'ยืนยันเบอร์ใหม่ก่อน'}
    >
      <Form
        submit={asksPin ? 'ตั้ง PIN และรับร้านคืน' : 'ส่งรหัสไปเบอร์ใหม่'}
        busy={busy}
        disabled={needsCode && !code.isReady}
        error={error}
        onSubmit={submit}
      >
        {needsCode && !code.isSent && <p>ใส่เบอร์ใหม่ที่ลงท้าย {newPhoneEnd}</p>}
        {needsCode && code.fields}
        {asksPin && newPin.fields}
      </Form>
      {needsCode && code.isSent && (
        <Button disabled={busy} onClick={code.reset}>
          แก้เบอร์ใหม่ หรือส่งรหัสใหม่
        </Button>
      )}
      <Button disabled={busy} onClick={onBack}>
        ย้อนกลับ
      </Button>
    </Screen>
  );
}

/** ใส่เบอร์ใหม่ แล้วใส่รหัสที่ส่งไป */
function useNewPhoneCode() {
  const [phone, setPhone] = useState('');
  const [phoneError, setPhoneError] = useState<string>();
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [code, setCode] = useState('');

  /** ส่งรหัส หรือคืนรหัสที่ใส่แล้ว */
  const next = async (): Promise<Codes | null> => {
    if (challengeId) return { challengeId, code };
    const invalid = fieldErrors(recoveryPhoneSchema.safeParse({ phone })).phone;
    setPhoneError(invalid);
    if (!invalid) setChallengeId((await api.recoveryCode(phone)).challengeId);
    return null;
  };
  const fields = challengeId ? (
    <TextField
      label="รหัสจาก SMS ที่เบอร์ใหม่"
      hint={`ส่งไปที่ ${phone} แล้ว รหัสใช้ได้ 5 นาที`}
      inputMode="numeric"
      autoComplete="one-time-code"
      autoFocus
      value={code}
      onChange={(event) => setCode(onlyDigits(event.target.value, 6))}
    />
  ) : (
    <TextField
      label="เบอร์ใหม่ของเจ้าของ"
      type="tel"
      inputMode="tel"
      autoComplete="off"
      value={phone}
      error={phoneError}
      onChange={(event) => setPhone(event.target.value)}
    />
  );
  const reset = () => {
    setChallengeId(null);
    setCode('');
  };
  return {
    fields,
    next,
    reset,
    isSent: challengeId !== null,
    isReady: !challengeId || code.length === 6,
  };
}

/** รู้รหัสข้อผิดพลาดด้วย เพื่อบอกทางอื่นที่ยังทำได้ */
function useCodedTask() {
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const { busy, error, run: runTask } = useTask();
  const run = (task: () => Promise<void>) =>
    runTask(async () => {
      setErrorCode(null);
      try {
        await task();
      } catch (caught) {
        if (caught instanceof ApiError) setErrorCode(caught.code);
        throw caught;
      }
    });
  return { busy, error, errorCode, run };
}
