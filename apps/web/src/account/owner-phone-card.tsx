import { newPhoneCodeSchema, type OwnerPhone } from '@pos/core';
import { useEffect, useState } from 'react';
import { Button, Card, Dialog, Notice, TextField } from '../platform/index.ts';
import styles from './account.module.css';
import { ApiError, api } from './api.ts';
import { momentText } from './membership-text.ts';
import { useOwnerTask } from './owner-task.tsx';
import { Form, fieldErrors, onlyDigits } from './screen.tsx';

type Step =
  | { name: 'current' }
  | { name: 'new'; currentId: string }
  | { name: 'confirm'; currentId: string; currentCode: string; newId: string }
  | { name: 'done' };

/** เบอร์ที่ใช้เข้าร้าน เปลี่ยนได้เมื่อรับรหัสที่เบอร์เดิมได้ (spec A6) */
export function OwnerPhoneCard({ onEnded }: { onEnded: () => void }) {
  const [status, setStatus] = useState<OwnerPhone | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [code, setCode] = useState('');
  const [phone, setPhone] = useState('');
  const [phoneError, setPhoneError] = useState<string>();
  const { busy, error, run, clearError, confirm } = useOwnerTask(onEnded);

  const load = () => run(async () => setStatus(await api.ownerPhone()));
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    load();
  }, []);

  const goTo = (next: Step) => {
    setCode('');
    setStep(next);
  };
  const open = () => {
    clearError();
    setPhone('');
    setPhoneError(undefined);
    goTo({ name: 'current' });
  };
  const close = () => {
    setStep(null);
    // คำตอบอาจหายหลังเปลี่ยนแล้ว จึงแสดงสถานะจากเซิร์ฟเวอร์เสมอ
    load();
  };

  const sendCurrent = () =>
    run(async () => goTo({ name: 'new', currentId: (await api.currentPhoneCode()).challengeId }));
  const sendNew = (currentId: string) => {
    const input = { challengeId: currentId, code, phone };
    const invalid = fieldErrors(newPhoneCodeSchema.safeParse(input)).phone;
    setPhoneError(invalid);
    if (invalid) return;
    run(async () => {
      const { challengeId } = await api.newPhoneCode(input);
      goTo({ name: 'confirm', currentId, currentCode: code, newId: challengeId });
    });
  };
  const change = (currentId: string, newId: string) =>
    run(async () => {
      try {
        setStatus(
          await api.changePhone({ currentChallengeId: currentId, challengeId: newId, code }),
        );
      } catch (caught) {
        // กดซ้ำหลังคำตอบหาย รหัสถูกใช้ไปแล้วเพราะเปลี่ยนสำเร็จ
        const mayBeDone =
          caught instanceof ApiError && ['offline', 'otp_expired'].includes(caught.code);
        const latest = mayBeDone ? await api.ownerPhone().catch(() => null) : null;
        if (!latest || latest.changedAt === status?.changedAt) throw caught;
        setStatus(latest);
      }
      goTo({ name: 'done' });
    });

  if (!status) {
    return (
      error && (
        <>
          <Notice tone="error">{error}</Notice>
          <Button onClick={load}>ลองใหม่</Button>
        </>
      )
    );
  }
  const codeField = (label: string, hint: string) => (
    <TextField
      label={label}
      hint={hint}
      inputMode="numeric"
      autoComplete="one-time-code"
      value={code}
      onChange={(event) => setCode(onlyDigits(event.target.value, 6))}
    />
  );
  const cancel = (
    <Button disabled={busy} onClick={close}>
      ไม่เปลี่ยน
    </Button>
  );
  return (
    <>
      <Card>
        <div className={styles.form}>
          <h2>เบอร์ที่ใช้เข้าร้าน</h2>
          <div className={styles.item}>
            <strong>ลงท้าย {status.phoneEnd}</strong>
            {!status.changeableAt && (
              <Button aria-label="เปลี่ยนเบอร์ที่ใช้เข้าร้าน" disabled={busy} onClick={open}>
                เปลี่ยนเบอร์
              </Button>
            )}
          </div>
          {status.changedAt && (
            <p className={styles.detail}>เปลี่ยนเมื่อ {momentText(status.changedAt)}</p>
          )}
          {status.changeableAt && (
            <p className={styles.detail}>
              เปลี่ยนได้อีกครั้งหลัง {momentText(status.changeableAt)} ระหว่างนี้เบอร์เดิมเอากลับได้
            </p>
          )}
        </div>
      </Card>
      {step?.name === 'current' && (
        <Dialog title="ยืนยันเบอร์เดิม" onClose={close}>
          <Form submit="ส่งรหัสไปเบอร์เดิม" busy={busy} error={error} onSubmit={sendCurrent}>
            <p className={styles.detail}>ขั้นที่ 1 จาก 3</p>
            <p>เราจะส่งรหัสไปที่เบอร์เดิมที่ลงท้าย {status.phoneEnd}</p>
            <Notice>
              <strong>ซิมเดิมหาย?</strong> ขอซิมใหม่เบอร์เดิมจากค่ายมือถือก่อน แล้วกลับมาทำต่อ
            </Notice>
          </Form>
          {cancel}
        </Dialog>
      )}
      {step?.name === 'new' && (
        <Dialog title="ใส่เบอร์ใหม่" onClose={close}>
          <Form
            submit="ส่งรหัสไปเบอร์ใหม่"
            busy={busy}
            disabled={code.length < 6}
            error={error}
            onSubmit={() => sendNew(step.currentId)}
          >
            <p className={styles.detail}>ขั้นที่ 2 จาก 3</p>
            {codeField('รหัสจาก SMS ที่เบอร์เดิม', `ส่งไปที่เบอร์ลงท้าย ${status.phoneEnd} แล้ว ใช้ได้ 5 นาที`)}
            <TextField
              label="เบอร์ใหม่"
              type="tel"
              inputMode="tel"
              autoComplete="off"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              error={phoneError}
            />
          </Form>
          <Button disabled={busy} onClick={sendCurrent}>
            ส่งรหัสไปเบอร์เดิมอีกครั้ง
          </Button>
          {cancel}
        </Dialog>
      )}
      {step?.name === 'confirm' && (
        <Dialog title="ยืนยันเบอร์ใหม่" onClose={close}>
          <Form
            submit="เปลี่ยนเบอร์"
            busy={busy}
            disabled={code.length < 6}
            error={error}
            onSubmit={() => change(step.currentId, step.newId)}
          >
            <p className={styles.detail}>ขั้นที่ 3 จาก 3</p>
            {codeField('รหัสจาก SMS ที่เบอร์ใหม่', `ส่งไปที่ ${phone} แล้ว ใช้ได้ 5 นาที`)}
            <Notice>
              <strong>เก็บซิมเดิมไว้ 7 วัน</strong> คนที่ถือซิมเดิมเอาเบอร์กลับได้ในช่วงนี้
            </Notice>
            <p className={styles.detail}>มือถือเครื่องอื่นของเจ้าของต้องเข้าใช้ใหม่ เครื่องขายใช้ต่อได้</p>
          </Form>
          <Button
            disabled={busy}
            onClick={() => {
              clearError();
              goTo({ name: 'new', currentId: step.currentId });
              // การยืนยันเบอร์เดิมยังใช้ได้ช่วงสั้น ๆ จึงไม่ต้องใส่ใหม่
              setCode(step.currentCode);
            }}
          >
            แก้เบอร์ใหม่ หรือส่งรหัสใหม่
          </Button>
          {cancel}
        </Dialog>
      )}
      {step?.name === 'done' && (
        <Dialog title="เปลี่ยนเบอร์แล้ว" onClose={() => setStep(null)}>
          <Notice icon="ok">ครั้งต่อไปเข้าร้านด้วยเบอร์ใหม่ที่ลงท้าย {status.phoneEnd}</Notice>
          <p>เก็บซิมเดิมไว้ 7 วัน คนที่ถือซิมเดิมเอาเบอร์กลับได้ในช่วงนี้</p>
          <p className={styles.detail}>ถ้าร้านรับเงินด้วยพร้อมเพย์เบอร์เดิม ให้แก้ที่เมนูพร้อมเพย์ด้วย</p>
          <Button variant="next" onClick={() => setStep(null)}>
            เสร็จแล้ว
          </Button>
        </Dialog>
      )}
      {confirm}
    </>
  );
}
